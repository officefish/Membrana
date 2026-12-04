/**
 * Исполнитель фазы `move` закрытия сессии (#2736 блок v1; M3 П4, П13) — ТОЛЬКО под боевым ключом.
 *
 * Ключ выключен: шаг не читает и не пишет ничего. Привязка этого шага снимает предохранитель кольца (`hasCloseStep`),
 * поэтому «ключ выключен → ноль вызовов» обязаны держать обе фазы сами. Ключ включён: задание в фазе `move` берётся под
 * лиз, задание и сессия перечитываются ПОД лизом. Помеченные (P), затем выбранные (S) переносятся из буфера в папку
 * сессии кусками ≤ `MAX_MOVE_BATCH_SAMPLES`. Состояния переноса в памяти нет: буфер — журнал состояния, повтор видит
 * перенесённые «уже не в буфере» (`not-in-buffer`) и не везёт их второй раз.
 *
 * Путь переноса — человеческого массового вывоза (`SamplesService.moveBatch`): тот же планировщик `planMoveBatch`
 * (порядок, судья места `axisRefuses`, причины `no-space` / `not-in-buffer`), та же ось цели из `getQuota`, тот же
 * оператор со второй проверкой происхождения `collection: { kind: 'buffer' }`. Сам `moveBatch` позвать нельзя: его дверь
 * закрыта для папки сессии (`assertUploadAllowed`, M4 К8 — «кладёт только исполнитель закрытия»).
 *
 * Отказ места (в куске есть `no-space`) → дальше не везём (S не отнимает место у P), пауза `no_space` на сессии,
 * задание остаётся в `move`. Всё вывезено → фаза `delete` условной записью; `no_space`, если стояла, снимается.
 */
import { Inject, Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';

import { APP_CONFIG } from '../../../config/config.tokens';
import type { AppConfig } from '../../../config/env.schema';
import type { RecordingSession, RecordingSessionCloseJob } from '../../../prisma/client';
import { PrismaModule } from '../../../prisma/prisma.module';
import { PrismaService } from '../../../prisma/prisma.service';
import { DevicesModule } from '../../devices/devices.module';
import { DevicesService } from '../../devices/devices.service';
import { isDue, type RetryPolicyJobStatus } from '../../downgrade-archive/purge-retry-policy';
import { MAX_MOVE_BATCH_SAMPLES, planMoveBatch, type MoveBatchRow } from '../../samples/move-batch-plan';
import { CLOSE_PHASE_MOVE, bindCloseStep } from '../close/close-entry-points';
import { failCloseJob } from '../close/recording-session-close.runner';
import { PAUSE_NO_SPACE } from '../doors/session-words';
import { RecordingSessionLifecycleModule } from '../lifecycle/recording-session-lifecycle.module';
import { CLOSE_JOB_LEASE_MS, PAUSE_AWAITING_RELEASE, RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';

/** Следующая фаза (M4 К4). Её исполнителя привязывает v2a; до того задание в ней покоится. */
export const CLOSE_PHASE_DELETE = 'delete';
export const MOVE_OUTCOME_KEY = 'move';
export type MoveTally = { moved: number; notInBuffer: number; noSpace: number; chunks: number };

const RUNNABLE: readonly string[] = ['pending', 'retry'] satisfies RetryPolicyJobStatus[];
const PAUSES: readonly (string | null)[] = [PAUSE_AWAITING_RELEASE, PAUSE_NO_SPACE];
const due = (j: { status: string; attempt: number; nextAttemptAt: Date | null }, now: Date) => RUNNABLE.includes(j.status) && isDue({ status: j.status as RetryPolicyJobStatus, attempt: j.attempt, nextAttemptAt: j.nextAttemptAt }, now);
const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Очередь кусков: P целиком раньше S, каждый адрес один раз, куски режутся по порядку задания; внутри куска порядок судит планировщик человека. */
export function moveQueue(job: Pick<RecordingSessionCloseJob, 'pinnedIds' | 'selectedIds'>): string[][] {
  const pinned = [...new Set(idsOf(job.pinnedIds))];
  const selected = [...new Set(idsOf(job.selectedIds))].filter((id) => !pinned.includes(id));
  const chunks = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / MAX_MOVE_BATCH_SAMPLES) }, (_, i) => ids.slice(i * MAX_MOVE_BATCH_SAMPLES, (i + 1) * MAX_MOVE_BATCH_SAMPLES));
  return [...chunks(pinned), ...chunks(selected)];
}

@Injectable()
export class MovePhase implements OnModuleInit {
  private readonly logger = new Logger(MovePhase.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DevicesService,
    private readonly lifecycle: RecordingSessionLifecycleService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>,
  ) {}

  onModuleInit(): void {
    bindCloseStep(CLOSE_PHASE_MOVE, (now) => this.runMovePhase(now));
  }

  async runMovePhase(now: Date): Promise<Record<string, number>> {
    if (this.config.SESSION_PURGE_LIVE_ENABLED !== true) return {};
    let movesRun = 0;
    for (const seen of await this.prisma.recordingSessionCloseJob.findMany({ where: { phase: CLOSE_PHASE_MOVE, status: { in: [...RUNNABLE] } }, orderBy: { createdAt: 'asc' } })) {
      try {
        if (due(seen, now)) movesRun += await this.runOne(seen.sessionId, now);
      } catch (error) {
        this.logger.warn({ sessionId: seen.sessionId, error: error instanceof Error ? error.name : 'unknown' }, 'recording-sessions move: job bookkeeping failed');
      }
    }
    return { movesRun };
  }

  private async runOne(sessionId: string, now: Date): Promise<number> {
    if (!(await this.lifecycle.claimCloseJob(sessionId, now))) return 0;
    // Копия до лиза могла устареть: фаза, статус, выборка — только из строки ПОД лизом (П13: рестарт с середины).
    const job = await this.prisma.recordingSessionCloseJob.findUnique({ where: { sessionId } });
    const session = await this.prisma.recordingSession.findUnique({ where: { id: sessionId } });
    if (!job || !session || job.phase !== CLOSE_PHASE_MOVE || !due(job, now) || session.state !== 'pause' || !PAUSES.includes(session.pauseReason)) {
      await this.prisma.recordingSessionCloseJob.updateMany({ where: { sessionId, leaseUntil: new Date(now.getTime() + CLOSE_JOB_LEASE_MS) }, data: { leaseUntil: null } });
      return 0;
    }
    try {
      await this.moveAll(session, job);
    } catch (error) {
      const next = await failCloseJob(this.prisma, job, CLOSE_PHASE_MOVE, error, now);
      this.logger.warn({ sessionId, attempt: next.attempt, status: next.status }, 'recording-sessions move: phase failed');
    }
    return 1;
  }

  private async moveAll(session: RecordingSession, job: RecordingSessionCloseJob): Promise<void> {
    const folderId = session.folderCollectionId;
    if (!folderId) throw Object.assign(new Error('у сессии нет папки'), { name: 'MoveNoFolder' });
    const run: MoveTally = { moved: 0, notInBuffer: 0, noSpace: 0, chunks: 0 };
    for (const chunk of moveQueue(job)) {
      const got = await this.placeChunk(session.deviceId, folderId, chunk);
      [run.moved, run.notInBuffer, run.noSpace, run.chunks] = [run.moved + got.moved, run.notInBuffer + got.notInBuffer, run.noSpace + got.noSpace, run.chunks + 1];
      if (run.noSpace > 0) break; // обрыв места: хвост остаётся в буфере, следующий кусок не отнимает место у этого
    }
    const done = run.noSpace === 0;
    const before = (job.outcomes ?? {}) as Record<string, unknown> & { move?: Partial<MoveTally> };
    const totals = Object.fromEntries((Object.keys(run) as (keyof MoveTally)[]).map((k) => [k, (before.move?.[k] ?? 0) + run[k]]));
    const record = { outcomes: { ...before, [MOVE_OUTCOME_KEY]: totals }, status: 'pending', lastError: null, nextAttemptAt: null, leaseUntil: null };
    const paused = { id: session.id, state: 'pause' as const };
    await this.prisma.$transaction(async (tx) => {
      const data = done ? { ...record, phase: CLOSE_PHASE_DELETE } : record;
      if ((await tx.recordingSessionCloseJob.updateMany({ where: { id: job.id, phase: CLOSE_PHASE_MOVE, leaseUntil: job.leaseUntil }, data })).count !== 1) return; // чужой лиз или изменённое задание — итог не пишется
      if (done) await tx.recordingSession.updateMany({ where: { ...paused, pauseReason: PAUSE_NO_SPACE }, data: { pauseReason: PAUSE_AWAITING_RELEASE } });
      else await tx.recordingSession.updateMany({ where: { ...paused, pauseReason: PAUSE_AWAITING_RELEASE }, data: { pauseReason: PAUSE_NO_SPACE } });
    });
  }

  /** Один кусок — как один вызов `moveBatch`: план по оси цели, затем оператор со второй проверкой происхождения. */
  private async placeChunk(deviceId: string, folderId: string, ids: string[]): Promise<Omit<MoveTally, 'chunks'>> {
    const { userStorage } = await this.devices.getQuota(deviceId);
    const found = await this.prisma.sample.findMany({ where: { deviceId, id: { in: ids } }, select: { id: true, sizeBytes: true, createdAt: true, collection: { select: { kind: true } } } });
    const rows = new Map<string, MoveBatchRow>(found.map((r) => [r.id, { sampleId: r.id, sizeBytes: r.sizeBytes, createdAtMs: r.createdAt.getTime(), inBuffer: r.collection.kind === 'buffer' }]));
    const { moveIds, stayed } = planMoveBatch({ requested: ids, rows, targetAxis: userStorage });
    const { count } = moveIds.length > 0 ? await this.prisma.sample.updateMany({ where: { deviceId, id: { in: [...moveIds] }, collection: { kind: 'buffer' } }, data: { collectionId: folderId, source: 'move' } }) : { count: 0 };
    const noSpace = stayed.filter((s) => s.reason === 'no-space').length;
    // `not-found` (проба удалена) — тоже «нет в буфере»; ускользнувшие между планом и оператором — туда же.
    return { moved: count, notInBuffer: stayed.length - noSpace + (moveIds.length - count), noSpace };
  }
}

/** Фаза `move` закрытия сессии (#2736 v1); тик зовёт её через `close-entry-points` после кольца. */
@Module({ imports: [PrismaModule, DevicesModule, RecordingSessionLifecycleModule], providers: [MovePhase] })
export class SessionMoveLiveModule {}
