/**
 * Закрытие сессии по полному буферу, предикат «освобождение подтверждено», признак папки сессии
 * (#2736 блок m2, часть 2; M3 П6, П8, П9; M4 К8).
 *
 * ПРОСЬБА, НЕ ЗАХВАТ. Полный буфер только ПРОСИТ закрытие условной записью: первая причина побеждает,
 * сессия в паузе — no-op. Сигналов два, оба в БД: первый отказ приёма по оси буфера и порог
 * `stopDecision` по квоте на тике. Эпизод отказа живёт в памяти процесса и сигналом НЕ служит (П9).
 */
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import { DevicesService } from '../../devices/devices.service';
import { REASON_BY_SUBJECT } from '../../samples/buffer-overflow-refusal';

// ESM-пакет из CJS-сервера — только динамическим импортом (тот же приём, что у понижения тарифа).
const loadCore = () => import('@membrana/media-library-service');

/** Папка сессии — набор прибора `kind = 'system'` с этим ключом (M4 К1). Создаёт её блок папки. */
export const RECORDING_SESSION_SYSTEM_KEY = 'recording-session';
/** Причина просьбы — тот же литерал, что у отказа приёма; носитель один — mapper отказа (зуб словаря). */
export const CLOSE_REASON_DEVICE_BUFFER_FULL = REASON_BY_SUBJECT.buffer;
/** Причина отказа публичного вноса проб в папку сессии: туда кладёт только исполнитель закрытия. */
export const RECORDING_SESSION_FOLDER_REFUSAL = 'recording_session_folder_internal_only';

const logger = new Logger('RecordingSessionBufferFull');
const nameOf = (error: unknown) => (error instanceof Error ? error.name : 'unknown');
type SessionWriter = Pick<PrismaService, 'recordingSession'>;

export const isRecordingSessionFolder = (collection: { kind: string; systemKey: string | null }): boolean =>
  collection.kind === 'system' && collection.systemKey === RECORDING_SESSION_SYSTEM_KEY;

/** Просьба закрытия идущей сессии прибора. Возвращает 1, если просьба записана; иначе 0 (нет идущей или причина уже есть). */
export async function requestCloseOnBufferFull(prisma: SessionWriter, deviceId: string, now: Date): Promise<number> {
  const where = { deviceId, state: 'running' as const, closeRequestReason: null };
  return (await prisma.recordingSession.updateMany({ where, data: { closeRequestReason: CLOSE_REASON_DEVICE_BUFFER_FULL, closeRequestedAt: now } })).count;
}

/** То же для ветки отказа приёма: сбой просьбы ответ загрузке не ломает — одна строка в лог. */
export async function requestCloseOnBufferFullQuietly(prisma: SessionWriter, deviceId: string, now: Date): Promise<void> {
  try {
    await requestCloseOnBufferFull(prisma, deviceId, now);
  } catch (error) {
    logger.warn({ deviceId, error: nameOf(error) }, 'recording-sessions: close request on buffer refusal failed');
  }
}

/**
 * «Освобождение подтверждено» (П6): в буфере нет проб с `createdAt ≤ closedAt` вне выбранных и помеченных, и ни одна
 * из выбранных и помеченных в буфере не лежит. Пробы паузы (`createdAt > closedAt`) не смотрятся — пустой буфер НЕ нужен.
 */
export function releaseConfirmed(input: { closedAt: Date; selectedIds: readonly string[]; pinnedIds: readonly string[]; bufferSamples: readonly { id: string; createdAt: Date }[] }): boolean {
  const placed = new Set([...input.selectedIds, ...input.pinnedIds]);
  return input.bufferSamples.every((s) => !placed.has(s.id) && s.createdAt.getTime() > input.closedAt.getTime());
}

// Тик зовёт функцию, а не класс: шагу порога нужна квота `DevicesService`, которой у службы жизненного цикла нет.
let thresholdStep: ((now: Date) => Promise<number>) | null = null;
export const bindBufferThresholdStep = (step: typeof thresholdStep): void => void (thresholdStep = step);
/** Шаг тика: число записанных просьб; шаг не привязан (юнит-тест службы) — 0. */
export const requestCloseOnFullBuffers = async (now: Date): Promise<number> => (thresholdStep ? thresholdStep(now) : 0);

@Injectable()
export class BufferFullCloseRequester implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly devices: DevicesService) {}

  onModuleInit(): void {
    bindBufferThresholdStep((now) => this.requestOnThreshold(now));
  }

  /** По каждой идущей сессии без просьбы: буфер дошёл до порога остановки — та же просьба. Сбой прибора соседей не держит. */
  async requestOnThreshold(now: Date): Promise<number> {
    const { stopDecision } = await loadCore();
    const running = await this.prisma.recordingSession.findMany({ where: { state: 'running', closeRequestReason: null }, select: { deviceId: true, startedAt: true, policySnapshot: true } });
    let requested = 0;
    for (const { deviceId, startedAt, policySnapshot } of running) {
      // Срок уже истёк — порог молчит (П8): шаг срока этим же тиком попросит `duration` с границей на сроке, а не «сейчас».
      const minutes = (policySnapshot as { durationMinutes?: number } | null)?.durationMinutes ?? Number.NaN;
      if (startedAt.getTime() + minutes * 60_000 <= now.getTime()) continue;
      try {
        const { buffer } = await this.devices.getQuota(deviceId);
        if (stopDecision({ usedBytes: buffer.usedBytes, limitBytes: buffer.limitBytes }).action === 'stop') requested += await requestCloseOnBufferFull(this.prisma, deviceId, now);
      } catch (error) {
        logger.warn({ deviceId, error: nameOf(error) }, 'recording-sessions: buffer threshold check failed');
      }
    }
    return requested;
  }
}
