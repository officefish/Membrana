/**
 * Исполнитель фазы `verify` закрытия сессии — сверка освобождения (#2736 блок v3; M3 П6, П7, П14), ТОЛЬКО под боевым ключом.
 *
 * Ключ выключен: ни чтения, ни записи. Ключ включён: задание берётся под лиз, задание и сессия перечитываются ПОД лизом.
 * Предикат: строки буфера ЭТОГО прибора с `createdAt ≤ closedAt` (пробы паузы не смотрятся), нарушитель — НЕ
 * `isPinnedByHuman` по текущему состоянию. Снимок задания не читается: нарушитель вне снимка тоже нарушитель.
 * 0 нарушителей → одна транзакция: задание `succeeded`, сессия `releaseConfirmedAt` + `cleanupSeq = max(прибора) + 1`
 * и `closed`/`closed_early`; бросок (в т.ч. P2002 по `@@unique([deviceId, cleanupSeq])`) откатывает её целиком → `failCloseJob`.
 * Есть нарушители → назад в `delete` со счётом политики (attempt+1); v2a/v2b попытку не сбрасывают, исчерпание —
 * `dead_letter` и пауза `close_failed` в той же транзакции. Выход из `dead_letter` — ручной.
 */
import type { MediaSample } from '@membrana/media-library-service' with { 'resolution-mode': 'import' };
import { Inject, Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';

import { APP_CONFIG } from '../../../config/config.tokens';
import type { AppConfig } from '../../../config/env.schema';
import type { RecordingSession, RecordingSessionCloseJob } from '../../../prisma/client';
import { PrismaModule } from '../../../prisma/prisma.module';
import { PrismaService } from '../../../prisma/prisma.service';
import { decideAfterAttempt, isDue, type RetryPolicyJobStatus } from '../../downgrade-archive/purge-retry-policy';
import { bindCloseStep } from '../close/close-entry-points';
import { failCloseJob, PAUSE_CLOSE_FAILED } from '../close/recording-session-close.runner';
import { CLOSE_PHASE_VERIFY } from '../delete/files/delete-files.phase';
import { PAUSE_NO_SPACE } from '../doors/session-words';
import { RecordingSessionLifecycleModule } from '../lifecycle/recording-session-lifecycle.module';
import { CLOSE_JOB_LEASE_MS, PAUSE_AWAITING_RELEASE, RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { CLOSE_PHASE_DELETE } from '../move/move.phase';

export const VERIFY_UNCONFIRMED = 'verify_unconfirmed';
export type VerifyOutcome = { checked: number; violators: number };

const loadCore = () => import('@membrana/media-library-service');
const RUNNABLE: readonly string[] = ['pending', 'retry'] satisfies RetryPolicyJobStatus[];
const PAUSES: readonly (string | null)[] = [PAUSE_AWAITING_RELEASE, PAUSE_NO_SPACE];
const due = (j: { status: string; attempt: number; nextAttemptAt: Date | null }, now: Date) => RUNNABLE.includes(j.status) && isDue({ status: j.status as RetryPolicyJobStatus, attempt: j.attempt, nextAttemptAt: j.nextAttemptAt }, now);
const named = (name: string, message: string) => Object.assign(new Error(message), { name });

@Injectable()
export class VerifyPhase implements OnModuleInit {
  private readonly logger = new Logger(VerifyPhase.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: RecordingSessionLifecycleService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>,
  ) {}

  onModuleInit(): void {
    bindCloseStep(CLOSE_PHASE_VERIFY, (now) => this.runVerifyPhase(now));
  }

  async runVerifyPhase(now: Date): Promise<Record<string, number>> {
    if (this.config.SESSION_PURGE_LIVE_ENABLED !== true) return {};
    let verifiesRun = 0;
    for (const seen of await this.prisma.recordingSessionCloseJob.findMany({ where: { phase: CLOSE_PHASE_VERIFY, status: { in: [...RUNNABLE] } }, orderBy: { createdAt: 'asc' } })) {
      try {
        if (due(seen, now)) verifiesRun += await this.runOne(seen.sessionId, now);
      } catch (error) {
        this.logger.warn({ sessionId: seen.sessionId, error: error instanceof Error ? error.name : 'unknown' }, 'recording-sessions verify: job bookkeeping failed');
      }
    }
    return { verifiesRun };
  }

  private async runOne(sessionId: string, now: Date): Promise<number> {
    if (!(await this.lifecycle.claimCloseJob(sessionId, now))) return 0;
    const job = await this.prisma.recordingSessionCloseJob.findUnique({ where: { sessionId } });
    const session = await this.prisma.recordingSession.findUnique({ where: { id: sessionId } });
    if (!job || !session || job.phase !== CLOSE_PHASE_VERIFY || !due(job, now) || session.state !== 'pause' || !PAUSES.includes(session.pauseReason)) {
      await this.prisma.recordingSessionCloseJob.updateMany({ where: { sessionId, leaseUntil: new Date(now.getTime() + CLOSE_JOB_LEASE_MS) }, data: { leaseUntil: null } });
      return 0;
    }
    try {
      await this.verify(session, job, now);
    } catch (error) {
      const next = await failCloseJob(this.prisma, job, CLOSE_PHASE_VERIFY, error, now);
      this.logger.warn({ sessionId, attempt: next.attempt, status: next.status }, 'recording-sessions verify: phase failed');
    }
    return 1;
  }

  private async verify(session: RecordingSession, job: RecordingSessionCloseJob, now: Date): Promise<void> {
    const { closedAt, deviceId } = session;
    if (!closedAt) throw named('VerifyNoClosedAt', 'у сессии в паузе нет границы closedAt');
    const { isPinnedByHuman } = await loadCore();
    const where = { deviceId, collection: { kind: 'buffer' as const }, createdAt: { lte: closedAt } };
    const rows = await this.prisma.sample.findMany({ where, select: { id: true, notes: true, label: true } });
    const violators = rows.filter((r) => !isPinnedByHuman({ notes: r.notes ?? undefined, label: r.label } as unknown as MediaSample)).length;
    const outcomes = { ...((job.outcomes ?? {}) as Record<string, unknown>), [CLOSE_PHASE_VERIFY]: { checked: rows.length, violators } satisfies VerifyOutcome };
    const held = { id: job.id, phase: CLOSE_PHASE_VERIFY, leaseUntil: job.leaseUntil }; // чужой лиз — ни задание, ни сессия
    if (violators === 0) {
      await this.prisma.$transaction(async (tx) => {
        if ((await tx.recordingSessionCloseJob.updateMany({ where: held, data: { status: 'succeeded', leaseUntil: null, lastError: null, outcomes } })).count !== 1) return;
        const { _max } = await tx.recordingSession.aggregate({ where: { deviceId }, _max: { cleanupSeq: true } });
        const state = session.closeReason === 'duration' ? ('closed' as const) : ('closed_early' as const);
        const data = { releaseConfirmedAt: now, cleanupSeq: (_max.cleanupSeq ?? 0) + 1, pauseReason: null, state };
        const { count } = await tx.recordingSession.updateMany({ where: { id: session.id, state: 'pause', releaseConfirmedAt: null }, data });
        if (count !== 1) throw named('VerifySessionMoved', 'сессия ушла из паузы под лизом'); // откат вместе с заданием
      });
      return;
    }
    const next = decideAfterAttempt(job, [{ action: 'failed', error: VERIFY_UNCONFIRMED }], now);
    await this.prisma.$transaction(async (tx) => {
      const data = { phase: CLOSE_PHASE_DELETE, status: next.status, attempt: next.attempt, nextAttemptAt: next.nextAttemptAt, lastError: VERIFY_UNCONFIRMED, leaseUntil: null, outcomes };
      if ((await tx.recordingSessionCloseJob.updateMany({ where: held, data })).count !== 1) return;
      const awaiting = { id: session.id, state: 'pause' as const, OR: [{ pauseReason: PAUSE_AWAITING_RELEASE }, { pauseReason: PAUSE_NO_SPACE }] };
      if (next.status === 'dead_letter') await tx.recordingSession.updateMany({ where: awaiting, data: { pauseReason: PAUSE_CLOSE_FAILED } });
    });
    this.logger.warn({ sessionId: session.id, violators, attempt: next.attempt, status: next.status }, 'recording-sessions verify: release unconfirmed, back to delete');
  }
}

/** Фаза `verify` закрытия сессии (#2736 v3); тик зовёт её через `close-entry-points` после файлов остатка. */
@Module({ imports: [PrismaModule, RecordingSessionLifecycleModule], providers: [VerifyPhase] })
export class SessionVerifyLiveModule {}
