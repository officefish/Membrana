/**
 * Исполнитель закрытия сессии записи — СУХОЙ ХОД (#2736 блок m2, часть 1; M3 П3, П5, П11, П13, П14).
 *
 * Фаза `select`: под лизом прочитать буфер прибора до `closedAt`, разложить на окно / помеченные / остаток,
 * измерить кандидатов ТЕМ ЖЕ измерителем и порядком, что понижение тарифа, и ЗАПИСАТЬ в задание выборку,
 * помеченные и снимок остатка. Переноса и удаления в этом файле НЕТ вовсе: ни одной записи в пробы и наборы.
 * Ключ выключен → пауза `live_off`, задание `waiting_live`; включён → задание ждёт в фазе `folder` (в этом спринте её
 * никто не исполняет). Отказ задания — повтор по политике уборщика, исчерпание — пауза `close_failed`; соседей не держит.
 */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { MediaSample } from '@membrana/media-library-service' with { 'resolution-mode': 'import' };

import { BlobStorageService } from '../../../blob/blob-storage.service';
import { APP_CONFIG } from '../../../config/config.tokens';
import type { AppConfig } from '../../../config/env.schema';
import { BUFFER_COLLECTION_ID } from '../../../lib/collection-ids';
import type { RecordingSession, RecordingSessionCloseJob } from '../../../prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { prismaSampleReader } from '../../collections/first-wave.registrar';
import { decideAfterAttempt, isDue, type RetryPolicyJobStatus } from '../../downgrade-archive/purge-retry-policy';
import { buildRankedOrder, measuredSetOf } from '../../downgrade-archive/ranked-order';
import { CLOSE_JOB_LEASE_MS, PAUSE_AWAITING_RELEASE, RecordingSessionLifecycleService, type SessionPolicySnapshot } from '../lifecycle/recording-session-lifecycle.service';
import { bindCloseRunner } from './close-entry-points';
import { pickSelection, remainderOf, sessionLowerBound, splitSessionBuffer } from './session-close-plan';

// ESM-пакеты из CJS-сервера — только динамическим импортом (тот же приём, что у понижения тарифа).
const loadHandlers = () => import('@membrana/plugin-handlers');
const loadCore = () => import('@membrana/media-library-service');

export const CLOSE_PHASE_SELECT = 'select';
/** Следующая фаза после выборки: порядок `select → folder → ring → move → delete → verify` (M4 К4). Исполняет её `folder/` и только под боевым ключом; в сухом ходе задание в ней покоится. */
export const CLOSE_PHASE_AFTER_SELECT = 'folder';
export const CLOSE_JOB_WAITING_LIVE = 'waiting_live';
export const PAUSE_LIVE_OFF = 'live_off';
export const PAUSE_CLOSE_FAILED = 'close_failed';
export const PAUSE_NO_SPACE = 'no_space'; // «нет места» (П10): ставит фаза кольца; живёт здесь — путь отказа обязан выводить и из неё
const JOB_DEAD_LETTER: RetryPolicyJobStatus = 'dead_letter';
/** В задание — только класс ошибки (как `errorSummary` уборщика): текст ошибки может нести путь файла. */
export const closeErrorCode = (error: unknown, phase: string = CLOSE_PHASE_SELECT): string => `${phase}_failed:${error instanceof Error ? error.name : 'unknown'}`.slice(0, 200);

/** Путь отказа задания, общий для фаз: попытка, срок повтора, причина-код; исчерпание — `dead_letter` и пауза «закрытие не удалось». */
export async function failCloseJob(prisma: Pick<PrismaService, '$transaction'>, job: Pick<RecordingSessionCloseJob, 'id' | 'sessionId' | 'attempt'>, phase: string, error: unknown, now: Date) {
  const code = closeErrorCode(error, phase);
  const next = decideAfterAttempt(job, [{ action: 'failed', error: code }], now);
  // Одна транзакция: «задание исчерпано» и «пауза — закрытие не удалось» пишутся вместе или не пишутся вовсе.
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.recordingSessionCloseJob.updateMany({ where: { id: job.id, phase }, data: { attempt: next.attempt, status: next.status, nextAttemptAt: next.nextAttemptAt, lastError: code, leaseUntil: null } });
    const awaiting = { id: job.sessionId, state: 'pause' as const, OR: [{ pauseReason: PAUSE_AWAITING_RELEASE }, { pauseReason: PAUSE_NO_SPACE }] };
    if (count === 1 && next.status === JOB_DEAD_LETTER) await tx.recordingSession.updateMany({ where: awaiting, data: { pauseReason: PAUSE_CLOSE_FAILED } });
  });
  return next;
}

@Injectable()
export class RecordingSessionCloseRunner implements OnModuleInit {
  private readonly logger = new Logger(RecordingSessionCloseRunner.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly blobs: BlobStorageService,
    private readonly lifecycle: RecordingSessionLifecycleService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>,
  ) {}

  onModuleInit(): void {
    bindCloseRunner((now) => this.runPendingCloseJobs(now));
  }

  /** Все задания в начальной фазе у сессий «ждёт освобождения». Наружу — только счёт взятых заданий. */
  async runPendingCloseJobs(now: Date): Promise<{ jobsRun: number }> {
    let jobsRun = 0;
    const sessions = await this.prisma.recordingSession.findMany({ where: { state: 'pause', pauseReason: PAUSE_AWAITING_RELEASE }, orderBy: { closedAt: 'asc' } });
    for (const session of sessions) {
      try {
        jobsRun += await this.runOne(session, now);
      } catch (error) {
        this.logger.warn({ sessionId: session.id, error: error instanceof Error ? error.name : 'unknown' }, 'recording-sessions close: job bookkeeping failed');
      }
    }
    return { jobsRun };
  }

  private async runOne(session: RecordingSession, now: Date): Promise<number> {
    const awaiting = { id: session.id, state: 'pause' as const, pauseReason: PAUSE_AWAITING_RELEASE };
    const read = () => this.prisma.recordingSessionCloseJob.findUnique({ where: { sessionId: session.id } });
    const due = (j: RecordingSessionCloseJob) => isDue({ status: j.status as RetryPolicyJobStatus, attempt: j.attempt, nextAttemptAt: j.nextAttemptAt }, now);
    // Пара «пауза ждёт освобождения + задание исчерпало попытки» выхода не имеет: лечим паузу, а не молчим.
    const heal = () => this.prisma.recordingSession.updateMany({ where: awaiting, data: { pauseReason: PAUSE_CLOSE_FAILED } });
    const seen = await read();
    if (!seen || seen.phase !== CLOSE_PHASE_SELECT) return 0;
    if (seen.status === JOB_DEAD_LETTER) {
      await heal();
      return 0;
    }
    // Задание не в свой срок — no-op без единой записи.
    if (!due(seen)) return 0;
    if (!(await this.lifecycle.claimCloseJob(session.id, now))) return 0;
    // Копия до лиза могла устареть (сосед успел отказать и снять лиз): счёт попыток и срок — только из строки ПОД лизом.
    const job = await read();
    if (!job || job.phase !== CLOSE_PHASE_SELECT || !due(job)) {
      await this.prisma.recordingSessionCloseJob.updateMany({ where: { sessionId: session.id, leaseUntil: new Date(now.getTime() + CLOSE_JOB_LEASE_MS) }, data: { leaseUntil: null } });
      if (job?.phase === CLOSE_PHASE_SELECT && job.status === JOB_DEAD_LETTER) await heal();
      return 0;
    }
    const stillSelect = { id: job.id, phase: CLOSE_PHASE_SELECT };
    try {
      const plan = await this.select(session);
      const live = this.config.SESSION_PURGE_LIVE_ENABLED === true;
      await this.prisma.$transaction(async (tx) => {
        const data = { ...plan.job, phase: CLOSE_PHASE_AFTER_SELECT, status: live ? 'pending' : CLOSE_JOB_WAITING_LIVE, lastError: null, nextAttemptAt: null, leaseUntil: null };
        if ((await tx.recordingSessionCloseJob.updateMany({ where: stillSelect, data })).count !== 1) return;
        const pauseReason = live ? PAUSE_AWAITING_RELEASE : PAUSE_LIVE_OFF;
        await tx.recordingSession.updateMany({ where: awaiting, data: { selectionMode: plan.selectionMode, pauseReason } });
      });
    } catch (error) {
      const next = await failCloseJob(this.prisma, job, CLOSE_PHASE_SELECT, error, now);
      this.logger.warn({ sessionId: session.id, attempt: next.attempt, status: next.status }, 'recording-sessions close: select failed');
    }
    return 1;
  }

  /** Выборка, помеченные и снимок остатка. Только чтение; объём и критерий — из снимка политики сессии. */
  private async select(session: RecordingSession) {
    const [handlers, core] = await Promise.all([loadHandlers(), loadCore()]);
    const policy = session.policySnapshot as unknown as Partial<SessionPolicySnapshot> | null;
    const { closedAt, deviceId } = session;
    const limit = policy?.selectionLimit;
    const criterion = policy?.criterion ?? '';
    if (!closedAt) throw new Error('у сессии в паузе нет границы closedAt');
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || !handlers.isChartListCriterion(criterion)) throw new Error('снимок политики сессии не читается: объём или критерий');
    const previous = await this.prisma.recordingSession.findFirst({ where: { deviceId, seq: { lt: session.seq } }, orderBy: { seq: 'desc' }, select: { closedAt: true } });
    // Повторное включение после закрытия предыдущей сдвигает границу: записи «при выключенных» — не кандидаты (слово владельца 03.12).
    const device = await this.prisma.device.findUnique({ where: { id: deviceId }, select: { sessionEnabledAt: true } });
    const where = { deviceId, collectionId: BUFFER_COLLECTION_ID, createdAt: { lte: closedAt } };
    const rows = await this.prisma.sample.findMany({ where, select: { id: true, createdAt: true, storageRef: true, notes: true, label: true }, orderBy: { id: 'asc' } });
    // «Помеченные» — тот же предикат, что у уборки и понижения тарифа; он читает только заметку и метку.
    const buffer = rows.map((r) => ({ id: r.id, createdAt: r.createdAt, storageRef: r.storageRef, pinned: core.isPinnedByHuman({ notes: r.notes ?? undefined, label: r.label } as unknown as MediaSample) }));
    const { scope, pinned, candidates } = splitSessionBuffer(buffer, { lowerBound: sessionLowerBound(previous?.closedAt, device?.sessionEnabledAt, session.startedAt), closedAt });
    // Пустое окно измерителю не подаётся: это пустая выборка, а не отказ `empty-set`.
    const reader = prismaSampleReader(this.prisma, this.blobs, handlers.sha256Hex);
    const outcome = candidates.length > 0 ? await handlers.measureSampleSet({ reader }, deviceId, BUFFER_COLLECTION_ID, candidates.map((r) => r.id)) : null;
    const order = buildRankedOrder(measuredSetOf(candidates.map((r) => ({ sampleId: r.id, createdAt: r.createdAt.getTime() })), outcome), criterion, handlers);
    const { selectedIds, selectionMode } = pickSelection(candidates, order, limit);
    const storageRefs = remainderOf(scope, selectedIds);
    const pinnedIds = pinned.map((r) => r.id);
    const refused = order.kind === 'measure-refused';
    const measured = refused ? { measureSkipped: null, roundsUnordered: null, refusal: { reason: order.reason, detail: order.detail } } : { measureSkipped: order.measureSkipped, roundsUnordered: order.roundsUnordered, refusal: null };
    const outcomes = { selected: selectedIds.length, pinned: pinnedIds.length, remainder: storageRefs.length, selectionMode, ...measured };
    return { selectionMode, job: { selectedIds, pinnedIds, storageRefs: storageRefs.map((r) => ({ ...r })), outcomes } };
  }
}
