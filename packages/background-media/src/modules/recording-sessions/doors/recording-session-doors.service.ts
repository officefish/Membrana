/**
 * Двери сессии записи для человека (#2736 блок m3; M3 П10): чтение текущей сессии и ручной выход из паузы.
 * Наружу — коды машины плюс фраза; адресов файлов, идентификаторов проб, номера задания, `cleanupSeq` и лиза в ответе
 * нет: поля перечислены поимённо. Удаления здесь НЕТ: `drop_unplaced` в сухом ходе — всегда отказ без единой записи.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG } from '../../../config/config.tokens';
import type { AppConfig } from '../../../config/env.schema';
import type { RecordingSession, RecordingSessionCloseJob } from '../../../prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import type { RetryPolicyJobStatus } from '../../downgrade-archive/purge-retry-policy';
import { PAUSE_CLOSE_FAILED, PAUSE_LIVE_OFF } from '../close/recording-session-close.runner';
import { PAUSE_AWAITING_RELEASE } from '../lifecycle/recording-session-lifecycle.service';
import { publicRing, ringDryWords } from '../ring/ring-plan';
import { NO_SESSION_WORDS, PAUSE_NO_SPACE, RESOLVE_WORDS, describeSession } from './session-words';
const JOB_PENDING: RetryPolicyJobStatus = 'pending';
const JOB_RETRY: RetryPolicyJobStatus = 'retry';
const JOB_DEAD_LETTER: RetryPolicyJobStatus = 'dead_letter';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOME_COUNTS = ['selected', 'pinned', 'remainder', 'measureSkipped', 'roundsUnordered'] as const;
export type ResolveRefusal = 'unknown_session' | 'wrong_state' | 'action_not_applicable' | 'invalid_action';
export type ResolveAnswer = { ok: true; effect: 'restarted' | 'backoff_cleared'; message: string } | { ok: false; reason: ResolveRefusal; message: string };
type JobRow = Pick<RecordingSessionCloseJob, 'phase' | 'status' | 'attempt' | 'nextAttemptAt' | 'outcomes'>;
const refuse = (reason: ResolveRefusal): ResolveAnswer => ({ ok: false, reason, message: RESOLVE_WORDS[reason] });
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
      // «Нет места» бывает только при живом переносе: ключ читается так же, как у исполнителя закрытия.
      canDropUnplaced: s.state === 'pause' && s.pauseReason === PAUSE_NO_SPACE && this.config.SESSION_PURGE_LIVE_ENABLED === true,
      ...(job ? { job: { phase: job.phase, status: job.status, attempt: job.attempt, nextAttemptAt: job.nextAttemptAt?.toISOString() ?? null, outcomes: publicOutcomes(job.outcomes) } } : {}),
    };
  }

  async resolve(deviceId: string, sessionId: string, action: unknown, now: Date): Promise<ResolveAnswer> {
    if (action !== 'retry' && action !== 'drop_unplaced') return refuse('invalid_action');
    // Чужая сессия неотличима от несуществующей: условие по прибору — в самом чтении.
    const s = UUID.test(sessionId) ? await this.prisma.recordingSession.findFirst({ where: { id: sessionId, deviceId }, include: { closeJob: true } }) : null;
    if (!s) return refuse('unknown_session');
    if (action === 'drop_unplaced') return refuse('action_not_applicable');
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
}
