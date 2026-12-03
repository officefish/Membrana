/**
 * Исполнитель фазы `folder` закрытия сессии (#2736 блок r1a; M4 К1, К4) — ТОЛЬКО под боевым ключом.
 *
 * Ключ выключен (весь спринт — сухой ход): шаг не читает и не пишет ничего, задание покоится в `folder` / `waiting_live`,
 * папки нет. Ключ включён: задание `pending` (или `retry` в свой срок) в фазе `folder` берётся под лиз, перечитывается,
 * создаётся папка со связью, фаза условной записью уходит в `ring`. Повтор — no-op. Отказ — общий путь отказа закрытия.
 */
import { Inject, Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';

import { APP_CONFIG } from '../../../config/config.tokens';
import type { AppConfig } from '../../../config/env.schema';
import type { RecordingSessionCloseJob } from '../../../prisma/client';
import { PrismaModule } from '../../../prisma/prisma.module';
import { PrismaService } from '../../../prisma/prisma.service';
import { isDue, type RetryPolicyJobStatus } from '../../downgrade-archive/purge-retry-policy';
import { bindCloseStep } from '../close/close-entry-points';
import { CLOSE_PHASE_AFTER_SELECT, failCloseJob } from '../close/recording-session-close.runner';
import { RecordingSessionLifecycleModule } from '../lifecycle/recording-session-lifecycle.module';
import { CLOSE_JOB_LEASE_MS, PAUSE_AWAITING_RELEASE, RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { ensureSessionFolder } from './session-folder';

export const CLOSE_PHASE_FOLDER = CLOSE_PHASE_AFTER_SELECT;
/** Фаза после папки (M4 К4). Исполняет её блок кольца; здесь — только имя, куда уходит задание. */
export const CLOSE_PHASE_RING = 'ring';
/** Статусы, с которыми фазу берут. `waiting_live` сюда не входит по построению: его снимает только включение ключа. */
const RUNNABLE: readonly string[] = ['pending', 'retry'] satisfies RetryPolicyJobStatus[];

@Injectable()
export class SessionFolderPhase implements OnModuleInit {
  private readonly logger = new Logger(SessionFolderPhase.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: RecordingSessionLifecycleService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>,
  ) {}

  onModuleInit(): void {
    bindCloseStep('folder', (now) => this.runFolderPhase(now));
  }

  async runFolderPhase(now: Date): Promise<Record<string, number>> {
    if (this.config.SESSION_PURGE_LIVE_ENABLED !== true) return {};
    let foldersRun = 0;
    const jobs = await this.prisma.recordingSessionCloseJob.findMany({ where: { phase: CLOSE_PHASE_FOLDER, status: { in: [...RUNNABLE] } }, orderBy: { createdAt: 'asc' } });
    for (const seen of jobs) {
      try {
        if (this.runnable(seen, now)) foldersRun += await this.runOne(seen.sessionId, now);
      } catch (error) {
        this.logger.warn({ sessionId: seen.sessionId, error: error instanceof Error ? error.name : 'unknown' }, 'recording-sessions folder: job bookkeeping failed');
      }
    }
    return { foldersRun };
  }

  private runnable(job: RecordingSessionCloseJob, now: Date): boolean {
    return job.phase === CLOSE_PHASE_FOLDER && RUNNABLE.includes(job.status) && isDue({ status: job.status as RetryPolicyJobStatus, attempt: job.attempt, nextAttemptAt: job.nextAttemptAt }, now);
  }

  private async runOne(sessionId: string, now: Date): Promise<number> {
    if (!(await this.lifecycle.claimCloseJob(sessionId, now))) return 0;
    // Копия до лиза могла устареть: фаза, статус и счёт попыток — только из строки ПОД лизом.
    const job = await this.prisma.recordingSessionCloseJob.findUnique({ where: { sessionId } });
    const session = await this.prisma.recordingSession.findUnique({ where: { id: sessionId } });
    if (!job || !session || !this.runnable(job, now) || session.state !== 'pause' || session.pauseReason !== PAUSE_AWAITING_RELEASE) {
      await this.prisma.recordingSessionCloseJob.updateMany({ where: { sessionId, leaseUntil: new Date(now.getTime() + CLOSE_JOB_LEASE_MS) }, data: { leaseUntil: null } });
      return 0;
    }
    try {
      await ensureSessionFolder(this.prisma, session, job);
      const data = { phase: CLOSE_PHASE_RING, status: 'pending', lastError: null, nextAttemptAt: null, leaseUntil: null };
      await this.prisma.recordingSessionCloseJob.updateMany({ where: { id: job.id, phase: CLOSE_PHASE_FOLDER }, data });
    } catch (error) {
      const next = await failCloseJob(this.prisma, job, CLOSE_PHASE_FOLDER, error, now);
      this.logger.warn({ sessionId, attempt: next.attempt, status: next.status }, 'recording-sessions folder: phase failed');
    }
    return 1;
  }
}

/** Фаза `folder` закрытия сессии (#2736 r1a); тик зовёт её через `close-entry-points` после шага выборки. */
@Module({ imports: [PrismaModule, RecordingSessionLifecycleModule], providers: [SessionFolderPhase] })
export class SessionFolderModule {}
