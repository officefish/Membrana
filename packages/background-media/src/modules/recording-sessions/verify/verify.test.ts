/**
 * Зубы фазы сверки освобождения (#2736 v3; M3 П6, П7, П14). Prisma — подставная память: условия `where` исполняются
 * (отношение `collection.kind`, `lte`, лиз), `@@unique([deviceId, cleanupSeq])` бросает P2002, транзакция откатывает
 * записанное. Лиз, политика повторов, путь отказа и `isPinnedByHuman` — НАСТОЯЩИЕ. Порчи — в описании PR.
 */
import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PURGE_MAX_ATTEMPTS } from '../../downgrade-archive/purge-retry-policy';
import { bindCloseStep, runPendingCloseJobs } from '../close/close-entry-points';
import { RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { VerifyPhase } from './verify.phase';

type Row = Record<string, unknown>;
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 4, 8, minutes));
const NOW = T(600);
const BUF = '__buffer__';
const num = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (key === 'collection') return (row.collectionId === BUF ? 'buffer' : 'other') === (cond as Row).kind;
    if (cond === null || cond instanceof Date || typeof cond !== 'object') return num(row[key]) === num(cond);
    const c = cond as { in?: unknown[]; lt?: unknown; lte?: unknown };
    if (c.in) return c.in.includes(row[key]);
    if (row[key] == null) return false;
    return c.lte !== undefined ? (num(row[key]) as number) <= (num(c.lte) as number) : (num(row[key]) as number) < (num(c.lt) as number);
  });
}
function table(rows: Row[], unique?: (r: Row, data: Row) => boolean) {
  const hit = (where: Row) => rows.filter((r) => matches(r, where));
  return {
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where).map((r) => ({ ...r }))),
    findUnique: vi.fn(async ({ where }: { where: Row }) => (hit(where)[0] ? { ...hit(where)[0] } : null)),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const got = hit(where);
      if (unique && got.some((r) => unique(r, data))) throw Object.assign(new Error('Unique constraint failed'), { name: 'PrismaClientKnownRequestError', code: 'P2002' });
      return { count: got.map((r) => Object.assign(r, data)).length };
    }),
    aggregate: vi.fn(async ({ where }: { where: Row }) => ({ _max: { cleanupSeq: hit(where).reduce<number | null>((m, r) => (r.cleanupSeq == null ? m : Math.max(m ?? 0, r.cleanupSeq as number)), null) } })),
  };
}

beforeEach(() => void vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
afterEach(() => { vi.restoreAllMocks(); bindCloseStep('verify', null); });

const smp = (id: string, minute: number, o: Row = {}): Row => ({ id, deviceId: 'dev', collectionId: BUF, createdAt: T(minute), notes: null, label: 'unlabeled', ...o });
const prev = (id: string, cleanupSeq: number, deviceId = 'dev'): Row => ({ id, deviceId, state: 'closed', pauseReason: null, releaseConfirmedAt: T(1), cleanupSeq });

/** Сессия `cur` прибора `dev` закрыта в T(100) и ждёт освобождения; задание в `verify`. */
function make(o: { live?: boolean; samples?: Row[]; sessions?: Row[]; session?: Row; job?: Row } = {}) {
  const sessions: Row[] = [{ id: 'cur', deviceId: 'dev', state: 'pause', pauseReason: 'awaiting_release', closedAt: T(100), closeReason: 'duration', releaseConfirmedAt: null, cleanupSeq: null, ...o.session }, ...(o.sessions ?? [])];
  const jobs: Row[] = [{ id: 'job-cur', sessionId: 'cur', phase: 'verify', status: 'pending', attempt: 0, nextAttemptAt: null, leaseUntil: null, outcomes: { delete: { deleted: 2 } }, lastError: null, createdAt: T(1), ...o.job }];
  const samples = o.samples ?? [];
  const tables = [sessions, jobs, samples];
  const $transaction = vi.fn(async (fn: (tx: unknown) => unknown) => {
    const before = tables.map((rows) => rows.map((r) => ({ ...r })));
    return Promise.resolve(prisma).then(fn).catch((error: unknown) => { tables.forEach((rows, t) => rows.splice(0, rows.length, ...before[t]!)); throw error; });
  });
  const seqTaken = (r: Row, data: Row) => data.cleanupSeq != null && sessions.some((s) => s !== r && s.deviceId === r.deviceId && s.cleanupSeq === data.cleanupSeq);
  const prisma = { recordingSession: table(sessions, seqTaken), recordingSessionCloseJob: table(jobs), sample: table(samples), $transaction };
  const phase = new VerifyPhase(prisma as never, new RecordingSessionLifecycleService(prisma as never), { SESSION_PURGE_LIVE_ENABLED: o.live !== false });
  const touched = () => Object.values(prisma).flatMap((t) => (typeof t === 'function' ? [t] : Object.values(t))).reduce((n, f) => n + f.mock.calls.length, 0);
  return { prisma, phase, touched, sessions, get job() { return jobs[0]!; }, get session() { return sessions[0]!; } }; // откат подменяет строки — читать живые
}
const confirmed = (cleanupSeq: number, state = 'closed') => ({ state, pauseReason: null, releaseConfirmedAt: NOW, cleanupSeq });

describe('фаза verify (сверка освобождения) под боевым ключом', () => {
  it('(1) ключ выключен, шаг привязан — ноль вызовов памяти; красный вход: ключ включён — сверка подтверждает', async () => {
    const off = make({ live: false });
    off.phase.onModuleInit();
    expect([await runPendingCloseJobs(NOW), await off.phase.runVerifyPhase(NOW), off.touched(), off.job.status, off.session.releaseConfirmedAt]).toEqual([{}, {}, 0, 'pending', null]);
    const on = make();
    on.phase.onModuleInit();
    expect([await runPendingCloseJobs(NOW), on.job.status, on.session.cleanupSeq]).toEqual([{ verifiesRun: 1 }, 'succeeded', 1]);
  });

  it.each([
    ['первая, duration', 'duration', [], 1, 'closed'],
    ['прежняя 1, policy_disabled', 'policy_disabled', [prev('s1', 1)], 2, 'closed_early'],
    ['прежние 3 и 5 (дыра), policy_changed', 'policy_changed', [prev('s3', 3), prev('s5', 5)], 6, 'closed_early'],
  ])('(2) пустой буфер → подтверждено (%s)', async (_n, closeReason, sessions, seq, state) => {
    const m = make({ session: { closeReason }, sessions });
    expect(await m.phase.runVerifyPhase(NOW)).toEqual({ verifiesRun: 1 });
    expect(m.session).toMatchObject(confirmed(seq, state));
    expect(m.job).toMatchObject({ phase: 'verify', status: 'succeeded', leaseUntil: null, lastError: null, outcomes: { delete: { deleted: 2 }, verify: { checked: 0, violators: 0 } } });
  });

  it('(3)(4) все строки ≤ closedAt помечены, непомеченные пробы паузы (> closedAt) не мешают → подтверждено', async () => {
    const samples = [smp('p1', 10, { label: 'drone' }), smp('p2', 100, { notes: 'не удалять' }), smp('z1', 101), smp('z2', 300)];
    const m = make({ samples });
    await m.phase.runVerifyPhase(NOW);
    expect([m.session, m.job.status, (m.job.outcomes as Row).verify]).toEqual([expect.objectContaining(confirmed(1)), 'succeeded', { checked: 2, violators: 0 }]);
  });

  it(`(5) нарушитель вне снимка → назад в delete, retry, attempt+1; цепочка verify→delete → dead_letter за ${PURGE_MAX_ATTEMPTS} шагов + close_failed`, async () => {
    const m = make({ samples: [smp('p1', 10, { label: 'drone' }), smp('back', 50)] }); // «человек вернул старую пробу» после v2a
    await m.phase.runVerifyPhase(NOW);
    expect(m.job).toMatchObject({ phase: 'delete', status: 'retry', attempt: 1, lastError: 'verify_unconfirmed', leaseUntil: null, outcomes: { delete: { deleted: 2 }, verify: { checked: 2, violators: 1 } } });
    expect([m.job.nextAttemptAt, m.session.releaseConfirmedAt, m.session.cleanupSeq, m.session.pauseReason]).toEqual([T(660), null, null, 'awaiting_release']);
    const statuses = [m.job.status];
    for (let step = 2; step <= PURGE_MAX_ATTEMPTS; step += 1) {
      Object.assign(m.job, { phase: 'verify', status: 'pending', nextAttemptAt: null, lastError: null }); // пустой проход v2a/v2b, attempt не тронут
      expect(await m.phase.runVerifyPhase(NOW)).toEqual({ verifiesRun: 1 });
      statuses.push(m.job.status);
    }
    expect([PURGE_MAX_ATTEMPTS, statuses, m.job.attempt, m.job.phase, m.job.nextAttemptAt, m.session.pauseReason, m.session.releaseConfirmedAt]).toEqual([5, ['retry', 'retry', 'retry', 'retry', 'dead_letter'], 5, 'delete', null, 'close_failed', null]);
  });

  it('(8б) сессия ушла из паузы под лизом — условие сессии не сработало → откат вместе с заданием, retry', async () => {
    const m = make();
    m.prisma.sample.findMany.mockImplementation(async () => ((m.session.state = 'closed'), []));
    await m.phase.runVerifyPhase(NOW);
    expect([m.session.cleanupSeq, m.session.releaseConfirmedAt, m.job.status, m.job.lastError]).toEqual([null, null, 'retry', 'verify_failed:VerifySessionMoved']);
  });

  it('(6) P2002 на cleanupSeq (соседняя сессия заняла номер после чтения max) → откат целиком, retry, lastError про verify', async () => {
    const m = make({ sessions: [prev('s1', 1)] });
    m.prisma.recordingSession.aggregate.mockResolvedValueOnce({ _max: { cleanupSeq: 0 } });
    await m.phase.runVerifyPhase(NOW);
    expect([m.session.releaseConfirmedAt, m.session.cleanupSeq, m.session.state, m.session.pauseReason]).toEqual([null, null, 'pause', 'awaiting_release']);
    expect(m.job).toMatchObject({ phase: 'verify', status: 'retry', attempt: 1, leaseUntil: null, lastError: 'verify_failed:PrismaClientKnownRequestError', outcomes: { delete: { deleted: 2 } } });
  });

  it('(7) идемпотентность: повтор после успеха задание не берёт, второго cleanupSeq нет', async () => {
    const m = make({ sessions: [prev('s1', 1)] });
    await m.phase.runVerifyPhase(NOW);
    const writes = m.prisma.recordingSession.updateMany.mock.calls.length;
    expect(await m.phase.runVerifyPhase(T(700))).toEqual({ verifiesRun: 0 });
    expect([m.session.cleanupSeq, m.sessions.map((s) => s.cleanupSeq), m.prisma.recordingSession.updateMany.mock.calls.length, m.job.status]).toEqual([2, [2, 1], writes, 'succeeded']);
    m.prisma.recordingSessionCloseJob.findMany.mockResolvedValueOnce([{ ...m.job, status: 'pending' }]); // устаревший список: сосед успел подтвердить
    expect([await m.phase.runVerifyPhase(T(700)), m.session.cleanupSeq, m.job.status, m.job.leaseUntil]).toEqual([{ verifiesRun: 0 }, 2, 'succeeded', null]);
  });

  it('(8) чужой лиз во время сверки — ни задание, ни сессия; и при подтверждении, и при нарушителе', async () => {
    for (const samples of [[], [smp('v', 50)]]) {
      const m = make({ samples });
      m.prisma.sample.findMany.mockImplementation(async () => ((m.job.leaseUntil = T(700)), samples.map((r) => ({ ...r }))));
      await m.phase.runVerifyPhase(NOW);
      expect([m.job.phase, m.job.status, m.job.attempt, m.job.outcomes, m.job.leaseUntil, m.session.releaseConfirmedAt, m.session.cleanupSeq]).toEqual(['verify', 'pending', 0, { delete: { deleted: 2 } }, T(700), null, null]);
    }
  });

  it('(8в) устаревший список: под лизом задание не в срок (retry до T(800)) → лиз снят, сверки нет', async () => {
    const m = make({ job: { status: 'retry', attempt: 2, nextAttemptAt: T(800) } });
    m.prisma.recordingSessionCloseJob.findMany.mockResolvedValueOnce([{ ...m.job, status: 'pending' }]);
    expect([await m.phase.runVerifyPhase(NOW), m.prisma.sample.findMany.mock.calls.length, m.job.status, m.job.attempt, m.job.leaseUntil]).toEqual([{ verifiesRun: 0 }, 0, 'retry', 2, null]);
  });

  it('(9) буфер и сессии другого прибора, строки вне буфера (папка сессии) не влияют ни на предикат, ни на max(cleanupSeq)', async () => {
    const m = make({ samples: [smp('alien', 50, { deviceId: 'dev-2' }), smp('kept', 50, { collectionId: 'session-cur' })], sessions: [prev('o9', 9, 'dev-2'), prev('s1', 1)] });
    await m.phase.runVerifyPhase(NOW);
    expect([m.session.cleanupSeq, m.job.status, (m.job.outcomes as Row).verify]).toEqual([2, 'succeeded', { checked: 0, violators: 0 }]);
  });
});
