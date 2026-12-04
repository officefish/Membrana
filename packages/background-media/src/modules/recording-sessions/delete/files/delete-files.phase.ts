/**
 * Исполнитель фазы `delete_files` закрытия сессии — файлы остатка (#2736 блок v2b; M3 П5, П13), ТОЛЬКО под боевым ключом.
 *
 * Ключ выключен: ни чтения, ни записи. Ключ включён: задание берётся под лиз, задание и сессия перечитываются ПОД лизом.
 * Пути — уникальные `storageRef` снимка `job.storageRefs` (битый снимок — отказ, fail-closed). На путь: живая ссылка
 * (`sample.count`) НЕПОСРЕДСТВЕННО перед удалением → не трогать; иначе `removeWithProof`; `failed` — один немедленный
 * повтор, затем в долг (`failedRefs` ≤ 100, полный счёт в `failed`). Долг сессию не держит: при любых исходах — одна
 * условная запись итога и фаза `verify`. Рестарт до записи — повтор прохода: удалённое даёт `already_absent` (П13).
 * Гонка живой ссылки — допущение (на путь буфера пишет только загрузка/перенос), как у кольца (`removeEvictedFiles`).
 */
import { Inject, Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';

import { BlobModule } from '../../../../blob/blob.module';
import { BlobStorageService } from '../../../../blob/blob-storage.service';
import { APP_CONFIG } from '../../../../config/config.tokens';
import type { AppConfig } from '../../../../config/env.schema';
import type { RecordingSessionCloseJob } from '../../../../prisma/client';
import { PrismaModule } from '../../../../prisma/prisma.module';
import { PrismaService } from '../../../../prisma/prisma.service';
import { isDue, type RetryPolicyJobStatus } from '../../../downgrade-archive/purge-retry-policy';
import { bindCloseStep } from '../../close/close-entry-points';
import { failCloseJob } from '../../close/recording-session-close.runner';
import { PAUSE_NO_SPACE } from '../../doors/session-words';
import { RecordingSessionLifecycleModule } from '../../lifecycle/recording-session-lifecycle.module';
import { CLOSE_JOB_LEASE_MS, PAUSE_AWAITING_RELEASE, RecordingSessionLifecycleService } from '../../lifecycle/recording-session-lifecycle.service';
import { CLOSE_PHASE_DELETE_FILES } from '../rows/delete-rows.phase';

/** Следующая фаза: сверка (v3). Имени в `STEP_ORDER` пока нет — задание в ней покоится. */
export const CLOSE_PHASE_VERIFY = 'verify';
export const MAX_FAILED_REFS = 100;
export type FilesTally = { removed: number; alreadyAbsent: number; stillReferenced: number; failed: number; bytesFreed: number };
type FilesOutcome = FilesTally & { failedRefs: string[] };

const RUNNABLE: readonly string[] = ['pending', 'retry'] satisfies RetryPolicyJobStatus[];
const PAUSES: readonly (string | null)[] = [PAUSE_AWAITING_RELEASE, PAUSE_NO_SPACE];
const due = (j: { status: string; attempt: number; nextAttemptAt: Date | null }, now: Date) => RUNNABLE.includes(j.status) && isDue({ status: j.status as RetryPolicyJobStatus, attempt: j.attempt, nextAttemptAt: j.nextAttemptAt }, now);
/** Битый снимок — отказ, а не пустой список: иначе фаза тихо ушла бы в verify, оставив файлы. `[]` — законный пустой. */
const snapshotRefs = (v: unknown): string[] => {
  const list = Array.isArray(v) ? v.map((r: { storageRef?: unknown } | null) => r?.storageRef) : null;
  if (!list || !list.every((s): s is string => typeof s === 'string')) throw Object.assign(new Error('снимок путей битый'), { name: 'DeleteFilesSnapshotMalformed' });
  return [...new Set(list)];
};

@Injectable()
export class DeleteFilesPhase implements OnModuleInit {
  private readonly logger = new Logger(DeleteFilesPhase.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly blobs: BlobStorageService,
    private readonly lifecycle: RecordingSessionLifecycleService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>,
  ) {}

  onModuleInit(): void {
    bindCloseStep(CLOSE_PHASE_DELETE_FILES, (now) => this.runDeleteFilesPhase(now));
  }

  async runDeleteFilesPhase(now: Date): Promise<Record<string, number>> {
    if (this.config.SESSION_PURGE_LIVE_ENABLED !== true) return {};
    let deleteFilesRun = 0;
    for (const seen of await this.prisma.recordingSessionCloseJob.findMany({ where: { phase: CLOSE_PHASE_DELETE_FILES, status: { in: [...RUNNABLE] } }, orderBy: { createdAt: 'asc' } })) {
      try {
        if (due(seen, now)) deleteFilesRun += await this.runOne(seen.sessionId, now);
      } catch (error) {
        this.logger.warn({ sessionId: seen.sessionId, error: error instanceof Error ? error.name : 'unknown' }, 'recording-sessions delete_files: job bookkeeping failed');
      }
    }
    return { deleteFilesRun };
  }

  private async runOne(sessionId: string, now: Date): Promise<number> {
    if (!(await this.lifecycle.claimCloseJob(sessionId, now))) return 0;
    const job = await this.prisma.recordingSessionCloseJob.findUnique({ where: { sessionId } });
    const session = await this.prisma.recordingSession.findUnique({ where: { id: sessionId } });
    if (!job || !session || job.phase !== CLOSE_PHASE_DELETE_FILES || !due(job, now) || session.state !== 'pause' || !PAUSES.includes(session.pauseReason)) {
      await this.prisma.recordingSessionCloseJob.updateMany({ where: { sessionId, leaseUntil: new Date(now.getTime() + CLOSE_JOB_LEASE_MS) }, data: { leaseUntil: null } });
      return 0;
    }
    try {
      await this.removeAll(job);
    } catch (error) {
      const next = await failCloseJob(this.prisma, job, CLOSE_PHASE_DELETE_FILES, error, now);
      this.logger.warn({ sessionId, attempt: next.attempt, status: next.status }, 'recording-sessions delete_files: phase failed');
    }
    return 1;
  }

  /** Отказ диска (исход или бросок) — `failed`; бросок проверки ссылок — сбой бухгалтерии, уходит в failCloseJob. */
  private attempt(ref: string) {
    return this.blobs.removeWithProof(ref).catch(() => ({ action: 'failed' as const, bytesFreed: 0 }));
  }

  private async removeAll(job: RecordingSessionCloseJob): Promise<void> {
    const refs = snapshotRefs(job.storageRefs);
    const run: FilesOutcome = { removed: 0, alreadyAbsent: 0, stillReferenced: 0, failed: 0, bytesFreed: 0, failedRefs: [] };
    for (const ref of refs) {
      if ((await this.prisma.sample.count({ where: { storageRef: ref } })) > 0) {
        run.stillReferenced += 1;
        continue;
      }
      let got = await this.attempt(ref);
      if (got.action === 'failed') got = await this.attempt(ref); // один немедленный повтор, не цикл
      if (got.action === 'failed') run.failedRefs.push(ref);
      run[got.action === 'already_absent' ? 'alreadyAbsent' : got.action] += 1;
      run.bytesFreed += got.bytesFreed;
    }
    const before = (job.outcomes ?? {}) as Record<string, unknown> & { [CLOSE_PHASE_DELETE_FILES]?: Partial<FilesOutcome> };
    const prev = before[CLOSE_PHASE_DELETE_FILES] ?? {};
    const keys: (keyof FilesTally)[] = ['removed', 'alreadyAbsent', 'stillReferenced', 'failed', 'bytesFreed'];
    const totals = { ...Object.fromEntries(keys.map((k) => [k, (prev[k] ?? 0) + run[k]])), failedRefs: [...new Set([...(prev.failedRefs ?? []), ...run.failedRefs])].slice(0, MAX_FAILED_REFS) };
    const data = { phase: CLOSE_PHASE_VERIFY, outcomes: { ...before, [CLOSE_PHASE_DELETE_FILES]: totals }, status: 'pending', lastError: null, nextAttemptAt: null, leaseUntil: null };
    await this.prisma.recordingSessionCloseJob.updateMany({ where: { id: job.id, phase: CLOSE_PHASE_DELETE_FILES, leaseUntil: job.leaseUntil }, data }); // чужой лиз — итог не пишется
  }
}

/** Фаза `delete_files` закрытия сессии (#2736 v2b); тик зовёт её через `close-entry-points` после строк. */
@Module({ imports: [PrismaModule, BlobModule, RecordingSessionLifecycleModule], providers: [DeleteFilesPhase] })
export class SessionDeleteFilesLiveModule {}
