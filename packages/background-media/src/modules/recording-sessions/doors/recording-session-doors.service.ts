/**
 * Двери сессии записи для человека (#2736 блок m3; M3 П10): чтение текущей сессии и ручной выход из паузы.
 * Наружу — коды машины плюс фраза; адресов файлов, идентификаторов проб, номера задания, `cleanupSeq` и лиза в ответе
 * нет: поля перечислены поимённо. Удаления здесь НЕТ: ключ выключен — `drop_unplaced` отказ без единой записи; ключ
 * включён (v4) — дверь лишь переписывает задание (невлезшие выбранные → снимок остатка, фаза `delete`), удаляет фаза.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG } from '../../../config/config.tokens';
import type { AppConfig } from '../../../config/env.schema';
import type { Prisma, RecordingSession, RecordingSessionCloseJob } from '../../../prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import type { RetryPolicyJobStatus } from '../../downgrade-archive/purge-retry-policy';
import { CLOSE_PHASE_MOVE } from '../close/close-entry-points';
import { PAUSE_CLOSE_FAILED, PAUSE_LIVE_OFF } from '../close/recording-session-close.runner';
import { CLOSE_PHASE_RING } from '../folder/session-folder.phase';
import { PAUSE_AWAITING_RELEASE } from '../lifecycle/recording-session-lifecycle.service';
import { CLOSE_PHASE_DELETE } from '../move/move.phase';
import { publicRing, ringDryWords } from '../ring/ring-plan';
import { NO_SESSION_WORDS, PAUSE_NO_SPACE, RESOLVE_WORDS, describeSession, dropDoneWords, dropWarningWords } from './session-words';
const JOB_PENDING: RetryPolicyJobStatus = 'pending';
const JOB_RETRY: RetryPolicyJobStatus = 'retry';
const JOB_DEAD_LETTER: RetryPolicyJobStatus = 'dead_letter';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOME_COUNTS = ['selected', 'pinned', 'remainder', 'measureSkipped', 'roundsUnordered'] as const;
export type ResolveRefusal = 'unknown_session' | 'wrong_state' | 'action_not_applicable' | 'invalid_action';
export type ResolveAnswer = { ok: true; effect: 'restarted' | 'backoff_cleared' | 'unplaced_dropped'; message: string } | { ok: false; reason: ResolveRefusal; message: string };
type JobRow = Pick<RecordingSessionCloseJob, 'phase' | 'status' | 'attempt' | 'nextAttemptAt' | 'outcomes'>;
// Код наружу — машине; фраза — человеку: у отказа `drop_unplaced` своя фраза при том же коде (`wrong_state` человеку не показывать).
const refuse = (reason: ResolveRefusal, message: string = RESOLVE_WORDS[reason]): ResolveAnswer => ({ ok: false, reason, message });
const DROP_PHASES: readonly string[] = [CLOSE_PHASE_RING, CLOSE_PHASE_MOVE];
const DROP_OUTCOME_KEY = 'drop_unplaced';
const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const dropGate = (word: 'drop_repeated' | 'drop_busy' = 'drop_repeated') => Object.assign(new Error('drop_unplaced: ворота не пройдены'), { name: 'DropUnplacedGate', word });

/** Расклад задания по буферу — журналу состояния: «ещё в буфере» = не поместились; помеченный выбранный — помеченный. */
async function splitUnplaced(db: Pick<Prisma.TransactionClient, 'sample'>, deviceId: string, job: Pick<RecordingSessionCloseJob, 'selectedIds' | 'pinnedIds'> | null) {
  const pinned = [...new Set(idsOf(job?.pinnedIds))];
  const selected = [...new Set(idsOf(job?.selectedIds))].filter((id) => !pinned.includes(id));
  const rows = await db.sample.findMany({ where: { deviceId, id: { in: [...pinned, ...selected] } }, select: { id: true, storageRef: true, collection: { select: { kind: true } } } });
  const buffered = new Map(rows.filter((r) => r.collection.kind === 'buffer').map((r) => [r.id, r.storageRef]));
  const gone = (id: string) => !buffered.has(id);
  const drop = selected.filter((id) => !gone(id)).map((id) => ({ id, storageRef: buffered.get(id)! }));
  return { drop, selectedIds: selected.filter(gone), pinnedIds: pinned.filter(gone), pinnedLeft: pinned.length - pinned.filter(gone).length };
}
/** Застрявшая пара: пауза ещё «ждёт освобождения», а задание уже исчерпало попытки — исполнитель её не возьмёт. */
const isStranded = (session: Pick<RecordingSession, 'state' | 'pauseReason'>, job: Pick<JobRow, 'status'> | null): boolean =>
  session.state === 'pause' && session.pauseReason === PAUSE_AWAITING_RELEASE && job?.status === JOB_DEAD_LETTER;

/** Что сделает `retry`: заново запустит закрытие, снимет ожидание часа, либо ничего (`null`). */
export function retryKind(session: Pick<RecordingSession, 'state' | 'pauseReason'>, job: JobRow | null, now: Date): 'restart' | 'skip_backoff' | null {
  if (session.state !== 'pause') return null;
  if (session.pauseReason === PAUSE_CLOSE_FAILED || isStranded(session, job)) return 'restart';
  const waiting = job?.status === JOB_RETRY && job.nextAttemptAt !== null && job.nextAttemptAt.getTime() > now.getTime();
  return session.pauseReason === PAUSE_AWAITING_RELEASE && waiting ? 'skip_backoff' : null;
}

/** Итоги выборки — только счёт, режим и код отказа замера; свободный текст отказа наружу не идёт. */
function publicOutcomes(raw: unknown) {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const count = (v: unknown) => (typeof v === 'number' ? v : null);
  const counts = Object.fromEntries(OUTCOME_COUNTS.map((k) => [k, count(o[k])])) as Record<(typeof OUTCOME_COUNTS)[number], number | null>;
  const reason = (o.refusal as { reason?: unknown } | null)?.reason;
  return { ...counts, selectionMode: typeof o.selectionMode === 'string' ? o.selectionMode : null, refusal: typeof reason === 'string' ? { reason } : null, ring: publicRing(raw) };
}

@Injectable()
export class RecordingSessionDoorsService {
  private readonly logger = new Logger(RecordingSessionDoorsService.name);
  constructor(private readonly prisma: PrismaService, @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>) {}

  async current(deviceId: string, now: Date) {
    const s = await this.prisma.recordingSession.findFirst({ where: { deviceId }, orderBy: { seq: 'desc' }, include: { closeJob: true } });
    if (!s) {
      const device = await this.prisma.device.findUnique({ where: { id: deviceId }, select: { sessionPolicyEnabled: true } });
      const sessionsEnabled = device?.sessionPolicyEnabled === true;
      return { sessionId: null, sessionsEnabled, message: NO_SESSION_WORDS[sessionsEnabled ? 'enabled' : 'disabled'], canRetry: false, canDropUnplaced: false };
    }
    const job = s.closeJob;
    // «Нет места» бывает только при живом переносе: ключ читается так же, как у исполнителя закрытия.
    const canDropUnplaced = s.state === 'pause' && s.pauseReason === PAUSE_NO_SPACE && this.config.SESSION_PURGE_LIVE_ENABLED === true;
    // Числа предупреждения — на момент показа; наружу только счёт, без проб, путей и номера задания.
    const split = canDropUnplaced ? await splitUnplaced(this.prisma, deviceId, job) : null;
    // Застрявшей паре человек читает фразу «не удалось… Повторить», а не «ничего делать не нужно».
    const { message, unknown } = describeSession(isStranded(s, job) ? { ...s, pauseReason: PAUSE_CLOSE_FAILED } : s);
    if (unknown.length > 0) this.logger.warn({ sessionId: s.id, unknown }, 'recording-sessions doors: code without a human sentence');
    return {
      sessionId: s.id,
      seq: s.seq,
      state: s.state,
      ...(s.pauseReason ? { pauseReason: s.pauseReason } : {}),
      ...(s.closeReason ? { closeReason: s.closeReason } : {}),
      ...(s.selectionMode ? { selectionMode: s.selectionMode } : {}),
      startedAt: s.startedAt.toISOString(),
      ...(s.closedAt ? { closedAt: s.closedAt.toISOString() } : {}),
      // План кольца человек читает только в пробном режиме и только когда план посчитан.
      message: [message, s.pauseReason === PAUSE_LIVE_OFF ? ringDryWords(publicRing(job?.outcomes)) : null].filter(Boolean).join(' '),
      canRetry: retryKind(s, job, now) !== null,
      canDropUnplaced,
      ...(split ? { dropUnplaced: { deleteUpTo: split.drop.length, pinnedLeft: split.pinnedLeft, warning: dropWarningWords(split.drop.length, split.pinnedLeft) } } : {}),
      ...(job ? { job: { phase: job.phase, status: job.status, attempt: job.attempt, nextAttemptAt: job.nextAttemptAt?.toISOString() ?? null, outcomes: publicOutcomes(job.outcomes) } } : {}),
    };
  }

  async resolve(deviceId: string, sessionId: string, action: unknown, now: Date): Promise<ResolveAnswer> {
    if (action !== 'retry' && action !== 'drop_unplaced') return refuse('invalid_action');
    // Чужая сессия неотличима от несуществующей: условие по прибору — в самом чтении.
    const s = UUID.test(sessionId) ? await this.prisma.recordingSession.findFirst({ where: { id: sessionId, deviceId }, include: { closeJob: true } }) : null;
    if (!s) return refuse('unknown_session');
    if (action === 'drop_unplaced') return this.dropUnplaced(s, now);
    const kind = retryKind(s, s.closeJob, now);
    if (kind === 'restart') {
      const done = await this.prisma.$transaction(async (tx) => {
        const reset = { attempt: 0, nextAttemptAt: null, status: JOB_PENDING, lastError: null };
        // Застрявшая пара: пауза уже «ждёт освобождения», ворота — условная запись ЗАДАНИЯ «попытки исчерпаны».
        if (s.pauseReason === PAUSE_AWAITING_RELEASE) return (await tx.recordingSessionCloseJob.updateMany({ where: { sessionId: s.id, status: JOB_DEAD_LETTER }, data: reset })).count === 1;
        // Ворота — условная запись сессии: второй одинаковый повтор условие уже не пройдёт.
        const gate = await tx.recordingSession.updateMany({ where: { id: s.id, deviceId, state: 'pause', pauseReason: PAUSE_CLOSE_FAILED }, data: { pauseReason: PAUSE_AWAITING_RELEASE } });
        if (gate.count !== 1) return false;
        await tx.recordingSessionCloseJob.updateMany({ where: { sessionId: s.id }, data: reset });
        return true;
      });
      return done ? { ok: true, effect: 'restarted', message: RESOLVE_WORDS.restarted } : refuse('wrong_state');
    }
    if (kind === 'skip_backoff') {
      const { count } = await this.prisma.recordingSessionCloseJob.updateMany({ where: { sessionId: s.id, status: JOB_RETRY, nextAttemptAt: { gt: now } }, data: { nextAttemptAt: null } });
      return count === 1 ? { ok: true, effect: 'backoff_cleared', message: RESOLVE_WORDS.backoff_cleared } : refuse('wrong_state');
    }
    return refuse('wrong_state');
  }

  /**
   * «Удалить не поместившиеся» (M3 П10, П13): одна транзакция, ворота — условные записи задания и сессии; любой
   * `count ≠ 1` — откат и отказ. Невлезшие выбранные дописываются в снимок остатка, невлезшие помеченные снимаются
   * с задания (остаются в буфере, переносит человек), задание уходит в `delete`. Сама дверь ничего не удаляет.
   */
  private async dropUnplaced(s: RecordingSession & { closeJob: RecordingSessionCloseJob | null }, now: Date): Promise<ResolveAnswer> {
    if (this.config.SESSION_PURGE_LIVE_ENABLED !== true) return refuse('action_not_applicable');
    if (s.state !== 'pause' || s.pauseReason !== PAUSE_NO_SPACE) return refuse('wrong_state', RESOLVE_WORDS[s.closeJob?.phase === CLOSE_PHASE_DELETE ? 'drop_repeated' : 'drop_wrong_pause']);
    try {
      const counts = await this.prisma.$transaction(async (tx) => {
        const job = await tx.recordingSessionCloseJob.findUnique({ where: { sessionId: s.id } });
        const leaseFree = job !== null && (job.leaseUntil === null || job.leaseUntil.getTime() < now.getTime());
        if (job && !leaseFree) throw dropGate('drop_busy'); // сессию прямо сейчас проверяет исполнитель закрытия
        if (!job || !DROP_PHASES.includes(job.phase) || !Array.isArray(job.storageRefs)) throw dropGate();
        const split = await splitUnplaced(tx, s.deviceId, job);
        const refs = job.storageRefs as Prisma.InputJsonValue[];
        const storageRefs = [...refs, ...split.drop.filter((d) => !refs.some((r) => (r as { id?: unknown } | null)?.id === d.id))];
        const before = (job.outcomes ?? {}) as Record<string, unknown>;
        const outcomes = { ...before, [DROP_OUTCOME_KEY]: { dropped: split.drop.length, pinnedLeft: split.pinnedLeft } };
        const data = { selectedIds: split.selectedIds, pinnedIds: split.pinnedIds, storageRefs, outcomes, phase: CLOSE_PHASE_DELETE, status: JOB_PENDING, attempt: 0, nextAttemptAt: null, lastError: null };
        if ((await tx.recordingSessionCloseJob.updateMany({ where: { sessionId: s.id, phase: job.phase, leaseUntil: job.leaseUntil }, data })).count !== 1) throw dropGate();
        const gate = await tx.recordingSession.updateMany({ where: { id: s.id, deviceId: s.deviceId, state: 'pause', pauseReason: PAUSE_NO_SPACE }, data: { pauseReason: PAUSE_AWAITING_RELEASE } });
        if (gate.count !== 1) throw dropGate(); // бросок внутри транзакции откатывает и запись задания
        return { n: split.drop.length, m: split.pinnedLeft };
      });
      return { ok: true, effect: 'unplaced_dropped', message: dropDoneWords(counts.n, counts.m) };
    } catch (error) {
      if (error instanceof Error && error.name === 'DropUnplacedGate') return refuse('wrong_state', RESOLVE_WORDS[(error as Error & { word: 'drop_repeated' | 'drop_busy' }).word]);
      throw error;
    }
  }
}
