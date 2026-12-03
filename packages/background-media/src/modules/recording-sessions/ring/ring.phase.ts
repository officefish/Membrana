/**
 * Исполнитель фазы `ring` закрытия сессии (#2736 блок r1b, часть 2; M4 К4, К9) — ТОЛЬКО под боевым ключом.
 *
 * Ключ выключен: шаг не читает и не пишет ничего. ПРЕДОХРАНИТЕЛЬ: ключ включён, но исполнитель фазы `move` не привязан —
 * то же самое, ни чтения, ни записи: снос папок без потребителя освобождённого места необратим и бесполезен. Ключ включён: задание в фазе `ring` берётся под лиз; план считается
 * заново по текущим данным после КАЖДОЙ снятой папки. Места хватило → фаза условной записью уходит в `move` (пауза
 * «нет места», если стояла, снимается). Жертвы кончились, места нет → пауза `no_space`, задание остаётся в `ring`.
 * Отказ снятия строк — общий путь отказа закрытия: повторы, исчерпание — пауза «закрытие не удалось».
 */
import { Inject, Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';

import { BlobModule } from '../../../blob/blob.module';
import { BlobStorageService } from '../../../blob/blob-storage.service';
import { APP_CONFIG } from '../../../config/config.tokens';
import type { AppConfig } from '../../../config/env.schema';
import type { RecordingSession, RecordingSessionCloseJob } from '../../../prisma/client';
import { PrismaModule } from '../../../prisma/prisma.module';
import { PrismaService } from '../../../prisma/prisma.service';
import { DevicesModule } from '../../devices/devices.module';
import { DevicesService } from '../../devices/devices.service';
import { isDue, type RetryPolicyJobStatus } from '../../downgrade-archive/purge-retry-policy';
import { CLOSE_PHASE_MOVE, bindCloseStep, hasCloseStep } from '../close/close-entry-points';
import { failCloseJob } from '../close/recording-session-close.runner';
import { PAUSE_NO_SPACE } from '../doors/session-words';
import { CLOSE_PHASE_RING } from '../folder/session-folder.phase';
import { RecordingSessionLifecycleModule } from '../lifecycle/recording-session-lifecycle.module';
import { CLOSE_JOB_LEASE_MS, PAUSE_AWAITING_RELEASE, RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { readRingInput } from './ring-dry.step';
import { evictSessionFolder, lockFolderSamples, removeEvictedFiles, type EvictDeps, type LockFolderSamples } from './ring-evict';
import { RING_OUTCOME_KEY, planRing, type RingSkipped } from './ring-plan';

export const RING_LOCK_PORT = Symbol('RING_LOCK_PORT');
const RUNNABLE: readonly string[] = ['pending', 'retry'] satisfies RetryPolicyJobStatus[];
const PAUSES: readonly (string | null)[] = [PAUSE_AWAITING_RELEASE, PAUSE_NO_SPACE];
const due = (j: { status: string; attempt: number; nextAttemptAt: Date | null }, now: Date) => RUNNABLE.includes(j.status) && isDue({ status: j.status as RetryPolicyJobStatus, attempt: j.attempt, nextAttemptAt: j.nextAttemptAt }, now);

@Injectable()
export class RingPhase implements OnModuleInit {
  private readonly logger = new Logger(RingPhase.name);
  private readonly deps: EvictDeps;
  private warnedNoMove = false;
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DevicesService,
    private readonly lifecycle: RecordingSessionLifecycleService,
    blobs: BlobStorageService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>,
    @Inject(RING_LOCK_PORT) lock: LockFolderSamples,
  ) {
    this.deps = { prisma, blobs, lock };
  }

  onModuleInit(): void {
    bindCloseStep(CLOSE_PHASE_RING, (now) => this.runRingPhase(now));
  }

  async runRingPhase(now: Date): Promise<Record<string, number>> {
    if (this.config.SESSION_PURGE_LIVE_ENABLED !== true) return {};
    if (!hasCloseStep(CLOSE_PHASE_MOVE)) {
      // Одно предупреждение на процесс, не на каждый тик.
      if (!this.warnedNoMove) this.logger.warn('recording-sessions ring: live key is on but no executor is bound for phase "move" — ring stays off');
      this.warnedNoMove = true;
      return {};
    }
    let ringsRun = 0;
    for (const seen of await this.prisma.recordingSessionCloseJob.findMany({ where: { phase: CLOSE_PHASE_RING, status: { in: [...RUNNABLE] } }, orderBy: { createdAt: 'asc' } })) {
      try {
        if (due(seen, now)) ringsRun += await this.runOne(seen.sessionId, now);
      } catch (error) {
        this.logger.warn({ sessionId: seen.sessionId, error: error instanceof Error ? error.name : 'unknown' }, 'recording-sessions ring: job bookkeeping failed');
      }
    }
    return { ringsRun };
  }

  private async runOne(sessionId: string, now: Date): Promise<number> {
    if (!(await this.lifecycle.claimCloseJob(sessionId, now))) return 0;
    // Копия до лиза могла устареть: фаза, статус и счёт попыток — только из строки ПОД лизом.
    const job = await this.prisma.recordingSessionCloseJob.findUnique({ where: { sessionId } });
    const session = await this.prisma.recordingSession.findUnique({ where: { id: sessionId } });
    if (!job || !session || job.phase !== CLOSE_PHASE_RING || !due(job, now) || session.state !== 'pause' || !PAUSES.includes(session.pauseReason)) {
      await this.prisma.recordingSessionCloseJob.updateMany({ where: { sessionId, leaseUntil: new Date(now.getTime() + CLOSE_JOB_LEASE_MS) }, data: { leaseUntil: null } });
      return 0;
    }
    try {
      await this.evictUntilFits(session, job, now);
    } catch (error) {
      const next = await failCloseJob(this.prisma, job, CLOSE_PHASE_RING, error, now);
      this.logger.warn({ sessionId, attempt: next.attempt, status: next.status }, 'recording-sessions ring: phase failed');
    }
    return 1;
  }

  private async evictUntilFits(session: RecordingSession, job: RecordingSessionCloseJob, now: Date): Promise<void> {
    const { deviceId } = session;
    let [evicted, deadLetter] = [0, 0];
    // Долг по файлам уже снятых папок (сбой между строками и файлами, отложенный повтор) — до новых жертв.
    for (const debt of await this.prisma.sessionFolderEviction.findMany({ where: { deviceId, status: { in: [...RUNNABLE] } } })) {
      const victim = await this.prisma.recordingSession.findUnique({ where: { id: debt.victimSessionId }, select: { folderEvictedAt: true } });
      if (victim?.folderEvictedAt && due(debt, now) && (await removeEvictedFiles(this.deps, debt, now)) === 'dead_letter') deadLetter += 1;
    }
    const lateSkipped: RingSkipped[] = [];
    const plan = async () => {
      const [{ userStorage }, input] = [await this.devices.getQuota(deviceId), await readRingInput(this.prisma, session, job)];
      const candidates = input.candidates.filter((c) => !lateSkipped.some((s) => s.victimSessionId === c.session.id));
      return planRing({ ...input, candidates, quota: { limitBytes: userStorage.limitBytes, usedBytes: userStorage.usedBytes } });
    };
    let ring = await plan();
    for (let next = ring.taken[0]; next; ring = await plan(), next = ring.taken[0]) {
      const victim = await this.prisma.recordingSession.findUnique({ where: { id: next.victimSessionId } });
      const done = victim ? await evictSessionFolder(this.deps, victim, job, now) : { result: 'not_session_folder' as const };
      // Расхождение со снимком — отказ снятия строк: попытка задания, повтор по общей политике.
      if (done.result === 'snapshot_mismatch') throw Object.assign(new Error('набор строк папки разошёлся со снимком'), { name: 'RingSnapshotMismatch' });
      if (done.result === 'evicted') [evicted, deadLetter] = [evicted + 1, deadLetter + (done.fileStatus === 'dead_letter' ? 1 : 0)];
      else lateSkipped.push({ victimSessionId: next.victimSessionId, collectionId: next.collectionId, pinnedCount: done.result === 'skipped_pinned' ? 1 : 0 });
    }
    const before = (job.outcomes ?? {}) as { ring?: { evicted?: number; deadLetter?: number } };
    const totals = { evicted: (before.ring?.evicted ?? 0) + evicted, deadLetter: (before.ring?.deadLetter ?? 0) + deadLetter };
    const ringSkipped = [...ring.skippedPinned, ...lateSkipped];
    const record = { outcomes: { ...before, [RING_OUTCOME_KEY]: { ...ring, skippedPinned: ringSkipped, ...totals, plannedAt: now.toISOString() } }, ringSkipped, lastError: null, nextAttemptAt: null, leaseUntil: null };
    const paused = { id: session.id, state: 'pause' as const };
    await this.prisma.$transaction(async (tx) => {
      const data = ring.satisfied ? { ...record, phase: CLOSE_PHASE_MOVE, status: 'pending' } : record;
      if ((await tx.recordingSessionCloseJob.updateMany({ where: { id: job.id, phase: CLOSE_PHASE_RING, leaseUntil: job.leaseUntil }, data })).count !== 1) return; // оптимистичное условие — наш лиз: перехватили или изменили задание — итог не пишется
      if (ring.satisfied) await tx.recordingSession.updateMany({ where: { ...paused, pauseReason: PAUSE_NO_SPACE }, data: { pauseReason: PAUSE_AWAITING_RELEASE } });
      else await tx.recordingSession.updateMany({ where: { ...paused, pauseReason: PAUSE_AWAITING_RELEASE }, data: { pauseReason: PAUSE_NO_SPACE } });
    });
  }
}

/** Фаза `ring` закрытия сессии (#2736 r1b); тик зовёт её через `close-entry-points` после шага папки. */
@Module({
  imports: [PrismaModule, BlobModule, DevicesModule, RecordingSessionLifecycleModule],
  providers: [RingPhase, { provide: RING_LOCK_PORT, useValue: lockFolderSamples }],
})
export class SessionRingLiveModule {}
