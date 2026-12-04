/**
 * Исполнитель фазы `delete` закрытия сессии — строки остатка (#2736 блок v2a; M3 П5, П13), ТОЛЬКО под боевым ключом.
 *
 * Ключ выключен: ни чтения, ни записи. Ключ включён: задание в `delete` берётся под лиз, задание и сессия перечитываются
 * ПОД лизом. Снимок — `job.storageRefs` (остаток `remainderOf`), константа, а не ожидание. Кусками ≤ `MAX_MOVE_BATCH_SAMPLES`,
 * на кусок одна транзакция: порт замка (`FOR UPDATE` строк куска) → пометка судится `isPinnedByHuman` на ЗАПЕРТЫХ строках →
 * непомеченные в буфере удаляются; поздняя помеченная везётся в папку сессии планировщиком и оператором v1 (места нет —
 * остаётся в буфере, `pinnedLateStayed`, не пауза); нет строки или уже не в буфере — `goneExternally`.
 * Сверка — арифметика на кусок: `|кусок| = deleted + pinnedLateMoved + pinnedLateStayed + goneExternally`, иначе откат куска
 * и `failCloseJob`. Успех → `delete_files` условной записью. Файлы не трогаются (v2b); рестарт видит удалённое как ушедшее.
 */
import type { MediaSample } from '@membrana/media-library-service' with { 'resolution-mode': 'import' };
import { Inject, Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';

import { APP_CONFIG } from '../../../../config/config.tokens';
import type { AppConfig } from '../../../../config/env.schema';
import type { Prisma, RecordingSession, RecordingSessionCloseJob } from '../../../../prisma/client';
import { PrismaModule } from '../../../../prisma/prisma.module';
import { PrismaService } from '../../../../prisma/prisma.service';
import { DevicesModule } from '../../../devices/devices.module';
import { DevicesService } from '../../../devices/devices.service';
import { isDue, type RetryPolicyJobStatus } from '../../../downgrade-archive/purge-retry-policy';
import { MAX_MOVE_BATCH_SAMPLES, planMoveBatch, type MoveBatchRow } from '../../../samples/move-batch-plan';
import { bindCloseStep } from '../../close/close-entry-points';
import { failCloseJob } from '../../close/recording-session-close.runner';
import { PAUSE_NO_SPACE } from '../../doors/session-words';
import { RecordingSessionLifecycleModule } from '../../lifecycle/recording-session-lifecycle.module';
import { CLOSE_JOB_LEASE_MS, PAUSE_AWAITING_RELEASE, RecordingSessionLifecycleService } from '../../lifecycle/recording-session-lifecycle.service';
import { CLOSE_PHASE_DELETE } from '../../move/move.phase';

/** Следующая фаза: файлы остатка (v2b). До привязки её исполнителя задание в ней покоится. */
export const CLOSE_PHASE_DELETE_FILES = 'delete_files';
export type DeleteTally = { deleted: number; pinnedLateMoved: number; pinnedLateStayed: number; goneExternally: number; chunks: number };

export interface LockedSnapshotRow { id: string; notes: string | null; label: string; inBuffer: boolean; sizeBytes: number; createdAt: Date }
/** Порт замка: единственное место raw SQL фазы. В юнит-зубах подменяется; зуб на настоящем Postgres — долг (вне зоны v2a). */
export type LockSnapshotRows = (tx: Prisma.TransactionClient, deviceId: string, ids: string[]) => Promise<LockedSnapshotRow[]>;
export const lockSnapshotRows: LockSnapshotRows = (tx, deviceId, ids) =>
  tx.$queryRaw<LockedSnapshotRow[]>`SELECT s."id"::text AS "id", s."notes", s."label"::text AS "label", (c."kind"::text = 'buffer') AS "inBuffer", s."sizeBytes", s."createdAt" FROM "Sample" s JOIN "Collection" c ON c."deviceId" = s."deviceId" AND c."id" = s."collectionId" WHERE s."deviceId" = ${deviceId}::uuid AND s."id" = ANY(${ids}::uuid[]) ORDER BY s."id" FOR UPDATE OF s`;
export const DELETE_ROWS_LOCK_PORT = Symbol('DELETE_ROWS_LOCK_PORT');

const loadCore = () => import('@membrana/media-library-service');
const RUNNABLE: readonly string[] = ['pending', 'retry'] satisfies RetryPolicyJobStatus[];
const PAUSES: readonly (string | null)[] = [PAUSE_AWAITING_RELEASE, PAUSE_NO_SPACE];
const due = (j: { status: string; attempt: number; nextAttemptAt: Date | null }, now: Date) => RUNNABLE.includes(j.status) && isDue({ status: j.status as RetryPolicyJobStatus, attempt: j.attempt, nextAttemptAt: j.nextAttemptAt }, now);
/** Битый снимок — отказ, а не пустой список (fail-closed): иначе фаза тихо ушла бы в delete_files. `[]` — законный пустой снимок. */
const snapshotIds = (v: unknown): string[] => {
  const list = Array.isArray(v) ? v.map((r: { id?: unknown } | null) => r?.id) : null;
  if (!list || !list.every((id): id is string => typeof id === 'string')) throw Object.assign(new Error('снимок остатка битый'), { name: 'DeleteSnapshotMalformed' });
  return [...new Set(list)];
};

@Injectable()
export class DeleteRowsPhase implements OnModuleInit {
  private readonly logger = new Logger(DeleteRowsPhase.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DevicesService,
    private readonly lifecycle: RecordingSessionLifecycleService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>,
    @Inject(DELETE_ROWS_LOCK_PORT) private readonly lock: LockSnapshotRows,
  ) {}

  onModuleInit(): void {
    bindCloseStep(CLOSE_PHASE_DELETE, (now) => this.runDeletePhase(now));
  }

  async runDeletePhase(now: Date): Promise<Record<string, number>> {
    if (this.config.SESSION_PURGE_LIVE_ENABLED !== true) return {};
    let deletesRun = 0;
    for (const seen of await this.prisma.recordingSessionCloseJob.findMany({ where: { phase: CLOSE_PHASE_DELETE, status: { in: [...RUNNABLE] } }, orderBy: { createdAt: 'asc' } })) {
      try {
        if (due(seen, now)) deletesRun += await this.runOne(seen.sessionId, now);
      } catch (error) {
        this.logger.warn({ sessionId: seen.sessionId, error: error instanceof Error ? error.name : 'unknown' }, 'recording-sessions delete: job bookkeeping failed');
      }
    }
    return { deletesRun };
  }

  private async runOne(sessionId: string, now: Date): Promise<number> {
    if (!(await this.lifecycle.claimCloseJob(sessionId, now))) return 0;
    const job = await this.prisma.recordingSessionCloseJob.findUnique({ where: { sessionId } });
    const session = await this.prisma.recordingSession.findUnique({ where: { id: sessionId } });
    if (!job || !session || job.phase !== CLOSE_PHASE_DELETE || !due(job, now) || session.state !== 'pause' || !PAUSES.includes(session.pauseReason)) {
      await this.prisma.recordingSessionCloseJob.updateMany({ where: { sessionId, leaseUntil: new Date(now.getTime() + CLOSE_JOB_LEASE_MS) }, data: { leaseUntil: null } });
      return 0;
    }
    try {
      await this.deleteAll(session, job);
    } catch (error) {
      const next = await failCloseJob(this.prisma, job, CLOSE_PHASE_DELETE, error, now);
      this.logger.warn({ sessionId, attempt: next.attempt, status: next.status }, 'recording-sessions delete: phase failed');
    }
    return 1;
  }

  private async deleteAll(session: RecordingSession, job: RecordingSessionCloseJob): Promise<void> {
    const folderId = session.folderCollectionId;
    if (!folderId) throw Object.assign(new Error('у сессии нет папки'), { name: 'DeleteNoFolder' });
    const ids = snapshotIds(job.storageRefs);
    const run: DeleteTally = { deleted: 0, pinnedLateMoved: 0, pinnedLateStayed: 0, goneExternally: 0, chunks: 0 };
    for (let i = 0; i < ids.length; i += MAX_MOVE_BATCH_SAMPLES) {
      const got = await this.prisma.$transaction((tx) => this.deleteChunk(tx, session.deviceId, folderId, ids.slice(i, i + MAX_MOVE_BATCH_SAMPLES)));
      (Object.keys(got) as (keyof typeof got)[]).forEach((k) => (run[k] += got[k]));
      run.chunks += 1;
    }
    const before = (job.outcomes ?? {}) as Record<string, unknown> & { delete?: Partial<DeleteTally> };
    const totals = Object.fromEntries((Object.keys(run) as (keyof DeleteTally)[]).map((k) => [k, (before.delete?.[k] ?? 0) + run[k]]));
    const data = { phase: CLOSE_PHASE_DELETE_FILES, outcomes: { ...before, [CLOSE_PHASE_DELETE]: totals }, status: 'pending', lastError: null, nextAttemptAt: null, leaseUntil: null };
    await this.prisma.recordingSessionCloseJob.updateMany({ where: { id: job.id, phase: CLOSE_PHASE_DELETE, leaseUntil: job.leaseUntil }, data }); // чужой лиз — итог не пишется
  }

  /** Один кусок под замком; арифметика не сошлась — бросок внутри транзакции откатывает кусок. */
  private async deleteChunk(tx: Prisma.TransactionClient, deviceId: string, folderId: string, chunk: string[]): Promise<Omit<DeleteTally, 'chunks'>> {
    const { isPinnedByHuman } = await loadCore();
    const inChunk = new Set(chunk);
    const inBuffer = (await this.lock(tx, deviceId, chunk)).filter((r) => r.inBuffer && inChunk.has(r.id));
    const pinned = (r: LockedSnapshotRow) => isPinnedByHuman({ notes: r.notes ?? undefined, label: r.label } as unknown as MediaSample);
    const [late, plain] = [inBuffer.filter(pinned), inBuffer.filter((r) => !pinned(r)).map((r) => r.id)];
    const buffer = { deviceId, collection: { kind: 'buffer' as const } };
    const deleted = plain.length > 0 ? (await tx.sample.deleteMany({ where: { ...buffer, id: { in: plain } } })).count : 0;
    let [pinnedLateMoved, pinnedLateStayed] = [0, 0];
    if (late.length > 0) {
      const { userStorage } = await this.devices.getQuota(deviceId);
      const rows = new Map<string, MoveBatchRow>(late.map((r) => [r.id, { sampleId: r.id, sizeBytes: Number(r.sizeBytes), createdAtMs: new Date(r.createdAt).getTime(), inBuffer: true }]));
      const { moveIds, stayed } = planMoveBatch({ requested: late.map((r) => r.id), rows, targetAxis: userStorage });
      pinnedLateMoved = moveIds.length > 0 ? (await tx.sample.updateMany({ where: { ...buffer, id: { in: [...moveIds] } }, data: { collectionId: folderId, source: 'move' } })).count : 0;
      pinnedLateStayed = stayed.filter((s) => s.reason === 'no-space').length;
    }
    const seen = new Set(inBuffer.map((r) => r.id));
    const goneExternally = chunk.filter((id) => !seen.has(id)).length;
    if (deleted + pinnedLateMoved + pinnedLateStayed + goneExternally !== chunk.length) throw Object.assign(new Error('сверка со снимком не сошлась'), { name: 'DeleteSnapshotMismatch' });
    return { deleted, pinnedLateMoved, pinnedLateStayed, goneExternally };
  }
}

/** Фаза `delete` (строки) закрытия сессии (#2736 v2a); тик зовёт её через `close-entry-points` после переноса. */
@Module({ imports: [PrismaModule, DevicesModule, RecordingSessionLifecycleModule], providers: [DeleteRowsPhase, { provide: DELETE_ROWS_LOCK_PORT, useValue: lockSnapshotRows }] })
export class SessionDeleteRowsLiveModule {}
