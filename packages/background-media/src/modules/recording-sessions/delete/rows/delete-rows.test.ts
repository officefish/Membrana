/**
 * Зубы фазы удаления строк остатка (#2736 v2a; M3 П5, П13). Prisma — подставная память (условия `where`, отношение
 * `collection.kind`, лиз, откат транзакции исполняются); порт замка подменён чтением памяти. Лиз, путь отказа,
 * планировщик переноса, судья места и `isPinnedByHuman` — НАСТОЯЩИЕ. Порчи, проверенные красным, — в описании PR.
 */
import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bindCloseStep, runPendingCloseJobs } from '../../close/close-entry-points';
import { RecordingSessionLifecycleService } from '../../lifecycle/recording-session-lifecycle.service';
import { DeleteRowsPhase, type LockSnapshotRows } from './delete-rows.phase';

type Row = Record<string, unknown>;
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 4, 8, minutes));
const NOW = T(600);
const BUF = '__buffer__';
const num = (v: unknown) => (v instanceof Date ? v.getTime() : v);
const kindOf = (r: Row) => (r.collectionId === BUF ? 'buffer' : 'system');

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (key === 'collection') return kindOf(row) === (cond as Row).kind;
    if (cond === null || cond instanceof Date || typeof cond !== 'object') return num(row[key]) === num(cond);
    const c = cond as { in?: unknown[]; lt?: unknown };
    if (c.in) return c.in.includes(row[key]);
    return row[key] != null && (num(row[key]) as number) < (num(c.lt) as number);
  });
}
function table(rows: Row[]) {
  const hit = (where: Row) => rows.filter((r) => matches(r, where));
  return {
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where)),
    findUnique: vi.fn(async ({ where }: { where: Row }) => (hit(where)[0] ? { ...hit(where)[0] } : null)),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => ({ count: hit(where).map((r) => Object.assign(r, data)).length })),
    deleteMany: vi.fn(async ({ where }: { where: Row }) => ({ count: hit(where).map((r) => rows.splice(rows.indexOf(r), 1)).length })),
  };
}

const smp = (id: string, o: Row = {}): Row => ({ id, deviceId: 'dev', collectionId: BUF, sizeBytes: 10, createdAt: T(5), notes: null, label: 'unlabeled', ...o });
const refs = (list: string[]) => list.map((id) => ({ id, storageRef: `blob/${id}` }));
const ids = (n: number) => Array.from({ length: n }, (_, i) => `r${String(i).padStart(4, '0')}`);
/** Честный порт: строки куска такими, какие они СЕЙЧАС в памяти (после замка). */
const honest = (samples: Row[]): LockSnapshotRows => async (_tx, deviceId, list) =>
  samples.filter((s) => s.deviceId === deviceId && list.includes(s.id as string)).map((s) => ({ id: s.id as string, notes: s.notes as string | null, label: s.label as string, inBuffer: s.collectionId === BUF, sizeBytes: s.sizeBytes as number, createdAt: s.createdAt as Date }));

/** Остаток r1..r3 в буфере; помеченная p1 и выбранная s1 (вне снимка), чужая x1 в буфере, u1 в наборе человека, f1 в папке. */
function make(o: { live?: boolean; limit?: number; snapshot?: string[]; samples?: Row[]; job?: Row; lock?: (s: Row[]) => LockSnapshotRows } = {}) {
  const sessions: Row[] = [{ id: 'cur', deviceId: 'dev', state: 'pause', pauseReason: 'awaiting_release', folderCollectionId: 'session-cur' }];
  const jobs: Row[] = [{ id: 'job-cur', sessionId: 'cur', phase: 'delete', status: 'pending', attempt: 0, nextAttemptAt: null, leaseUntil: null, storageRefs: refs(o.snapshot ?? ['r1', 'r2', 'r3']), outcomes: { selected: 1, move: { moved: 1 } }, lastError: null, createdAt: T(1), ...o.job }];
  const samples = o.samples ?? [smp('r1'), smp('r2'), smp('r3'), smp('p1', { label: 'drone' }), smp('s1'), smp('x1'), smp('u1', { collectionId: 'mine' }), smp('f1', { collectionId: 'session-cur' })];
  const tables = [sessions, jobs, samples];
  const $transaction = vi.fn(async (fn: (tx: unknown) => unknown) => {
    const before = tables.map((rows) => rows.map((r) => ({ ...r })));
    return Promise.resolve(prisma).then(fn).catch((error: unknown) => { tables.forEach((rows, t) => rows.splice(0, rows.length, ...before[t]!)); throw error; });
  });
  const prisma = { recordingSession: table(sessions), recordingSessionCloseJob: table(jobs), sample: table(samples), $transaction };
  const devices = { getQuota: vi.fn(async () => ({ userStorage: { limitBytes: o.limit ?? 1_000_000, usedBytes: 10 } })) };
  const lock = vi.fn((o.lock ?? honest)(samples));
  const phase = new DeleteRowsPhase(prisma as never, devices as never, new RecordingSessionLifecycleService(prisma as never), { SESSION_PURGE_LIVE_ENABLED: o.live !== false }, lock);
  const touched = () => Object.values(prisma).flatMap((t) => (typeof t === 'function' ? [t] : Object.values(t))).reduce((n, f) => n + f.mock.calls.length, devices.getQuota.mock.calls.length + lock.mock.calls.length);
  const deletes = () => prisma.sample.deleteMany.mock.calls.map(([a]) => (a as { where: { id: { in: string[] } } }).where.id.in);
  const where = (id: string) => samples.find((s) => s.id === id)?.collectionId ?? 'gone';
  return { prisma, phase, lock, samples, touched, deletes, where, get job() { return jobs[0]!; }, session: sessions[0]! }; // откат подменяет строки копиями
}
const tally = (deleted: number, pinnedLateMoved: number, pinnedLateStayed: number, goneExternally: number, chunks: number) => ({ deleted, pinnedLateMoved, pinnedLateStayed, goneExternally, chunks });
beforeEach(() => void vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
afterEach(() => (vi.restoreAllMocks(), bindCloseStep('delete', null)));

/** (3) поздняя пометка r2 после снимка: место есть → в папке сессии; места нет → в буфере, pinnedLateStayed. */
async function latePin(lock?: (s: Row[]) => LockSnapshotRows) {
  for (const [limit, at, outcome] of [[1_000_000, 'session-cur', tally(2, 1, 0, 0, 1)], [0, BUF, tally(2, 0, 1, 0, 1)]] as const) {
    const m = make({ limit, lock });
    m.samples.find((s) => s.id === 'r2')!.notes = 'не удалять';
    expect(await m.phase.runDeletePhase(NOW)).toEqual({ deletesRun: 1 });
    expect([m.where('r1'), m.where('r2'), m.where('r3'), m.deletes()]).toEqual(['gone', at, 'gone', [['r1', 'r3']]]);
    expect([m.job.phase, (m.job.outcomes as Row).delete, m.session.pauseReason]).toEqual(['delete_files', outcome, 'awaiting_release']);
  }
}

describe('фаза delete (строки остатка) под боевым ключом', () => {
  it('(1) ключ выключен, шаг привязан — ни чтения, ни записи; красный вход: ключ включён — шаг работает', async () => {
    const off = make({ live: false });
    off.phase.onModuleInit();
    expect([await runPendingCloseJobs(NOW), await off.phase.runDeletePhase(NOW), off.touched(), off.samples.length, off.job.phase]).toEqual([{}, {}, 0, 8, 'delete']);
    const on = make();
    on.phase.onModuleInit();
    expect([await runPendingCloseJobs(NOW), on.touched() > 0, on.job.phase]).toEqual([{ deletesRun: 1 }, true, 'delete_files']);
  });

  it('(2) обычный остаток: удалены ровно строки снимка; помеченная, выбранная, чужие и папка целы; delete_files, outcomes накоплены', async () => {
    const m = make({ job: { status: 'retry', attempt: 1, nextAttemptAt: T(500) } });
    expect(await m.phase.runDeletePhase(NOW)).toEqual({ deletesRun: 1 });
    expect([m.deletes(), m.samples.map((s) => s.id)]).toEqual([[['r1', 'r2', 'r3']], ['p1', 's1', 'x1', 'u1', 'f1']]);
    expect(m.job).toMatchObject({ phase: 'delete_files', status: 'pending', attempt: 1, leaseUntil: null, lastError: null, nextAttemptAt: null, outcomes: { selected: 1, move: { moved: 1 }, delete: tally(3, 0, 0, 0, 1) } });
    expect(await m.phase.runDeletePhase(T(601))).toEqual({ deletesRun: 0 }); // delete_files не привязан — задание покоится
  });

  it('(3) поздняя пометка: перенесена в папку сессии, не удалена; места нет — осталась в буфере, не пауза', () => latePin());

  it('(4) человек удалил строку / вынес в свой набор — goneExternally, его строка цела, фаза проходит', async () => {
    const m = make();
    m.samples.splice(m.samples.findIndex((s) => s.id === 'r1'), 1);
    m.samples.find((s) => s.id === 'r2')!.collectionId = 'mine';
    await m.phase.runDeletePhase(NOW);
    expect([m.where('r2'), m.deletes(), m.job.phase, (m.job.outcomes as Row).delete]).toEqual(['mine', [['r3']], 'delete_files', tally(1, 0, 0, 2, 1)]);
  });

  it('(5) пустой снимок — фаза проходит, ни одного удаления и замка (ложно-зелёное «счёт совпал»)', async () => {
    const m = make({ snapshot: [] });
    expect(await m.phase.runDeletePhase(NOW)).toEqual({ deletesRun: 1 });
    expect([m.prisma.sample.deleteMany.mock.calls.length, m.lock.mock.calls.length, m.samples.length, m.job.phase, (m.job.outcomes as Row).delete]).toEqual([0, 0, 8, 'delete_files', tally(0, 0, 0, 0, 0)]);
  });

  it('(6) порт-мутант отдаёт пометку ДО замка (устаревшие строки) — зуб (3) краснеет', async () => {
    const stale = (samples: Row[]): LockSnapshotRows => { const before = samples.map((s) => ({ ...s })); return (tx, dev, list) => honest(before)(tx, dev, list); };
    await expect(latePin(stale)).rejects.toThrow();
  });

  it('(7)(8) рестарт после частичного (П13): второй кусок упал — повтор не удаляет первый второй раз, счётчики сходятся; куски ≤ 2000', async () => {
    const all = ids(2001);
    const m = make({ snapshot: all, samples: all.map((id) => smp(id)) });
    const real = m.prisma.sample.deleteMany.getMockImplementation()!;
    m.prisma.sample.deleteMany.mockImplementationOnce(real).mockImplementationOnce(async () => { throw new Error('crash'); });
    await m.phase.runDeletePhase(NOW);
    expect([m.samples.map((s) => s.id), m.job.phase, m.job.status, m.job.lastError, m.job.leaseUntil]).toEqual([['r2000'], 'delete', 'retry', 'delete_failed:Error', null]);
    await m.phase.runDeletePhase(new Date(NOW.getTime() + 86_400_000));
    expect([m.lock.mock.calls.map(([, , list]) => list.length), m.deletes().map((c) => c.length)]).toEqual([[2000, 1, 2000, 1], [2000, 1, 1]]);
    expect([m.samples.length, m.job.phase, (m.job.outcomes as Row).delete]).toEqual([0, 'delete_files', tally(1, 0, 0, 2000, 2)]);
  });

  it('(9) чужой лиз во время удаления — итог не пишется, фаза остаётся delete', async () => {
    const m = make({ lock: (s) => (tx, dev, list) => (m.job.leaseUntil = T(700), honest(s)(tx, dev, list)) });
    await m.phase.runDeletePhase(NOW);
    expect([m.job.phase, m.job.outcomes, m.job.leaseUntil]).toEqual(['delete', { selected: 1, move: { moved: 1 } }, T(700)]);
  });

  it('(10) арифметика не сошлась (порт врёт «в буфере») — failCloseJob, кусок откатан, фаза delete', async () => {
    const m = make({ lock: (s) => async (tx, dev, list) => (await honest(s)(tx, dev, list)).map((r) => ({ ...r, inBuffer: true })) });
    m.samples.find((s) => s.id === 'r1')!.collectionId = 'mine';
    await m.phase.runDeletePhase(NOW);
    expect([m.samples.length, m.where('r2'), m.job.phase, m.job.status, m.job.attempt, m.job.lastError]).toEqual([8, BUF, 'delete', 'retry', 1, 'delete_failed:DeleteSnapshotMismatch']);
  });

  it.each([['объект', { id: 'r1' }], ['элемент без id', [...refs(['r1']), { storageRef: 'x' }]]])('битый снимок (%s) — failCloseJob, ни замка, ни удаления; фаза delete', async (_name, storageRefs) => {
    const m = make({ job: { storageRefs } });
    await m.phase.runDeletePhase(NOW);
    expect([m.lock.mock.calls.length, m.prisma.sample.deleteMany.mock.calls.length, m.job.phase, m.job.status, m.job.lastError]).toEqual([0, 0, 'delete', 'retry', 'delete_failed:DeleteSnapshotMalformed']);
  });
});
