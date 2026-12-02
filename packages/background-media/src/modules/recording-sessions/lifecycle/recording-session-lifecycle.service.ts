/**
 * Жизненный цикл сессии записи (эпик #2736, блок m1; M3 П1, П2, П8, П12, П14).
 *
 * Один тик по каждому прибору: открыть → попросить закрытие по сроку → попросить по политике → захватить
 * (`running → pause`, «ждёт освобождения») → завести задание закрытия. Выборки, переноса и удаления здесь
 * НЕТ (блок m2); задание только создаётся, лиз берёт исполнитель через `claimCloseJob`. Состояния в памяти
 * нет: захват, лиз и открытие — условными записями в БД (П12). Строки `idle` не бывает. Наружу — только счёт.
 */
import { Injectable, Logger } from '@nestjs/common';
import { requestCloseOnFullBuffers } from '../close/buffer-full-close';
import type { Prisma, RecordingSession } from '../../../prisma/client';

import { PrismaService } from '../../../prisma/prisma.service';
import { runPendingCloseJobs } from '../close/close-entry-points';

export const CLOSE_JOB_LEASE_MS = 10 * 60_000;
export const PAUSE_AWAITING_RELEASE = 'awaiting_release';
export type CloseRequestReason = 'duration' | 'policy_disabled' | 'policy_changed';
export type TickSkipReason = 'enabled_at_missing' | 'paused' | 'release_unconfirmed' | 'seq_collision';
export type SessionPolicySnapshot = { enabled: boolean; durationMinutes: number; selectionLimit: number; criterion: string };
export type TickCounter = 'opened' | 'requested' | 'captured' | 'jobsCreated' | 'skipped' | 'errors';
export type TickReport = Record<TickCounter, number> & { skipReasons: { reason: TickSkipReason; count: number }[] };

const DEVICE_SELECT = { id: true, sessionPolicyEnabled: true, sessionPolicyDurationMinutes: true, sessionPolicySelectionLimit: true, sessionPolicyCriterion: true, sessionEnabledAt: true } satisfies Prisma.DeviceSelect;
export type TickDevice = Prisma.DeviceGetPayload<{ select: typeof DEVICE_SELECT }>;

const isUniqueViolation = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';

export const snapshotOf = (d: TickDevice): SessionPolicySnapshot => ({
  enabled: d.sessionPolicyEnabled,
  durationMinutes: d.sessionPolicyDurationMinutes,
  selectionLimit: d.sessionPolicySelectionLimit,
  criterion: d.sessionPolicyCriterion,
});

/** Почему следующую сессию не открыть; `null` — можно (сессий нет либо последняя закрыта и освобождение подтверждено). */
export function openBlocker(device: TickDevice, last: RecordingSession | null): TickSkipReason | 'running' | 'not_enabled' | null {
  if (last?.state === 'running') return 'running';
  if (!device.sessionPolicyEnabled) return 'not_enabled';
  if (!device.sessionEnabledAt) return 'enabled_at_missing';
  if (last?.state === 'pause') return 'paused';
  return last && !last.releaseConfirmedAt ? 'release_unconfirmed' : null;
}

/** Просьбы закрытия по старшинству: срок (граница — сам срок, не тик), затем политика (граница — сейчас). */
export function closeRequestsFor(device: TickDevice, session: RecordingSession, now: Date): { reason: CloseRequestReason; at: Date }[] {
  const snap = session.policySnapshot as unknown as SessionPolicySnapshot;
  const cur = snapshotOf(device);
  const out: { reason: CloseRequestReason; at: Date }[] = [];
  const deadline = new Date(session.startedAt.getTime() + snap.durationMinutes * 60_000);
  if (deadline.getTime() <= now.getTime()) out.push({ reason: 'duration', at: deadline });
  if (!cur.enabled) out.push({ reason: 'policy_disabled', at: now });
  else if (cur.durationMinutes !== snap.durationMinutes || cur.selectionLimit !== snap.selectionLimit || cur.criterion !== snap.criterion) out.push({ reason: 'policy_changed', at: now });
  return out;
}

@Injectable()
export class RecordingSessionLifecycleService {
  private readonly logger = new Logger(RecordingSessionLifecycleService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Один тик. Отказ одного прибора остальных не обрывает: считается в `errors`. */
  async tick(now: Date): Promise<TickReport> {
    const report: TickReport = { opened: 0, requested: 0, captured: 0, jobsCreated: 0, skipped: 0, errors: 0, skipReasons: [] };
    report.requested += await requestCloseOnFullBuffers(now);
    const devices = await this.prisma.device.findMany({
      where: { OR: [{ sessionPolicyEnabled: true }, { recordingSessions: { some: { state: { in: ['running', 'pause'] } } } }] },
      select: DEVICE_SELECT,
    });
    for (const device of devices) {
      try {
        await this.tickDevice(device, now, report);
      } catch (error) {
        report.errors += 1;
        this.logger.warn({ deviceId: device.id, error: error instanceof Error ? error.name : 'unknown' }, 'recording-sessions tick: device failed');
      }
    }
    Object.assign(report, await runPendingCloseJobs(now));
    return report;
  }

  private async tickDevice(device: TickDevice, now: Date, report: TickReport): Promise<void> {
    let session = await this.open(device, now, report);
    if (session?.state === 'running') {
      const id = session.id;
      for (const { reason, at } of closeRequestsFor(device, session, now)) {
        // Первая причина побеждает (П8): условие `closeRequestReason: null` не даёт перезаписать просьбу.
        const where = { id, state: 'running' as const, closeRequestReason: null };
        report.requested += (await this.prisma.recordingSession.updateMany({ where, data: { closeRequestReason: reason, closeRequestedAt: at } })).count;
      }
      session = await this.prisma.recordingSession.findUnique({ where: { id } });
      if (session && (await this.capture(session))) {
        report.captured += 1;
        session = { ...session, state: 'pause', pauseReason: PAUSE_AWAITING_RELEASE };
      }
    }
    if (session?.state === 'pause' && session.pauseReason === PAUSE_AWAITING_RELEASE) report.jobsCreated += await this.ensureCloseJob(session.id);
  }

  /** Шаг 1. Возвращает последнюю сессию прибора (свежую, если открыл). Коллизия `seq` — перечитать и повторить один раз. */
  private async open(device: TickDevice, now: Date, report: TickReport): Promise<RecordingSession | null> {
    let last: RecordingSession | null = null;
    let blocker: ReturnType<typeof openBlocker> = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      last = await this.prisma.recordingSession.findFirst({ where: { deviceId: device.id }, orderBy: { seq: 'desc' } });
      blocker = openBlocker(device, last);
      if (blocker !== null) break;
      try {
        const startedAt = last ? now : device.sessionEnabledAt!; // П14: первая сессия — от включения.
        const data = { deviceId: device.id, seq: (last?.seq ?? 0) + 1, state: 'running' as const, startedAt, policySnapshot: snapshotOf(device) };
        const created = await this.prisma.recordingSession.create({ data });
        report.opened += 1;
        return created;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        blocker = 'seq_collision';
      }
    }
    if (blocker === null || blocker === 'running' || blocker === 'not_enabled') return last;
    const reason = blocker;
    const row = report.skipReasons.find((r) => r.reason === reason);
    if (row) row.count += 1;
    else report.skipReasons.push({ reason, count: 1 });
    report.skipped += 1;
    return last;
  }

  /** Шаг 4. Захват `running → pause`; без просьбы или при проигранной гонке — `false` (no-op). */
  async capture(session: Pick<RecordingSession, 'id' | 'closeRequestReason' | 'closeRequestedAt'>): Promise<boolean> {
    if (!session.closeRequestReason || !session.closeRequestedAt) return false;
    const { count } = await this.prisma.recordingSession.updateMany({
      where: { id: session.id, state: 'running', closeRequestReason: { not: null } },
      data: { state: 'pause', pauseReason: PAUSE_AWAITING_RELEASE, closedAt: session.closeRequestedAt, closeReason: session.closeRequestReason },
    });
    return count === 1;
  }

  /** Шаг 5. Задание закрытия в начальной фазе (умолчания схемы); дубль по `sessionId` — no-op. */
  private async ensureCloseJob(sessionId: string): Promise<number> {
    if (await this.prisma.recordingSessionCloseJob.findUnique({ where: { sessionId }, select: { id: true } })) return 0;
    try {
      await this.prisma.recordingSessionCloseJob.create({ data: { sessionId } });
      return 1;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return 0;
    }
  }

  /** Лиз задания на 10 мин условной записью (П8; образец — `claimJob` в `purge-journal.store.ts`). Живой чужой лиз — `false`. */
  async claimCloseJob(sessionId: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.recordingSessionCloseJob.updateMany({
      where: { sessionId, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
      data: { leaseUntil: new Date(now.getTime() + CLOSE_JOB_LEASE_MS) },
    });
    return count === 1;
  }
}
