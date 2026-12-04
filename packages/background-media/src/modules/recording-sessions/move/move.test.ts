/**
 * Зубы фазы переноса под боевым ключом (#2736 v1; M3 П4, П13). Prisma — подставная память: условия `where` исполняются
 * (включая отношение `collection.kind` и лиз), транзакция откатывает записанное; лиз, путь отказа, планировщик переноса
 * и судья места — НАСТОЯЩИЕ. Порчи, проверенные красным, — в описании PR.
 */
import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CLOSE_PHASE_MOVE, bindCloseStep, hasCloseStep, runPendingCloseJobs } from '../close/close-entry-points';
import { RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { RingPhase } from '../ring/ring.phase';
import { MovePhase } from './move.phase';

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
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where).map((r) => ({ ...r, collection: { kind: kindOf(r) } }))),
    findUnique: vi.fn(async ({ where }: { where: Row }) => (hit(where)[0] ? { ...hit(where)[0] } : null)),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => ({ count: hit(where).map((r) => Object.assign(r, data)).length })),
  };
}

const buf = (id: string, minute: number, sizeBytes = 10): Row => ({ id, deviceId: 'dev', collectionId: BUF, sizeBytes, createdAt: T(minute) });
const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(4, '0')}`);

/** Текущая сессия ждёт освобождения, задание в `move`; в библиотеке `limit` байт, занятых — сумма вне буфера. */
function make(o: { live?: boolean; limit?: number; pinned?: string[]; selected?: string[]; samples?: Row[]; job?: Row; atQuota?: (m: Row[]) => void } = {}) {
  const sessions: Row[] = [{ id: 'cur', deviceId: 'dev', state: 'pause', pauseReason: 'awaiting_release', folderCollectionId: 'session-cur' }];
  const jobs: Row[] = [{ id: 'job-cur', sessionId: 'cur', phase: 'move', status: 'pending', attempt: 0, nextAttemptAt: null, leaseUntil: null, pinnedIds: o.pinned ?? ['p1'], selectedIds: o.selected ?? ['s1', 's2'], outcomes: { selected: 2, ring: { evicted: 0 } }, lastError: null, createdAt: T(1), ...o.job }];
  const samples = o.samples ?? [buf('p1', 30), buf('s1', 10), buf('s2', 20)];
  const tables = [sessions, jobs, samples];
  const $transaction = vi.fn(async (fn: (tx: unknown) => unknown) => {
    const before = tables.map((rows) => rows.map((r) => ({ ...r })));
    return Promise.resolve(prisma).then(fn).catch((error: unknown) => { tables.forEach((rows, t) => rows.splice(0, rows.length, ...before[t]!)); throw error; });
  });
  const prisma = { recordingSession: table(sessions), recordingSessionCloseJob: table(jobs), sample: table(samples), collection: table([]), sessionFolderEviction: table([]), $transaction };
  const used = () => samples.filter((s) => s.collectionId !== BUF).reduce((n, s) => n + (s.sizeBytes as number), 0);
  const devices = { getQuota: vi.fn(async () => (o.atQuota?.(jobs), { userStorage: { limitBytes: o.limit ?? 1_000_000, usedBytes: used() } })) };
  const config = { SESSION_PURGE_LIVE_ENABLED: o.live !== false };
  const lifecycle = new RecordingSessionLifecycleService(prisma as never);
  const phase = new MovePhase(prisma as never, devices as never, lifecycle, config);
  const [lock, blobs] = [vi.fn(async () => []), { removeWithProof: vi.fn() }];
  const ring = new RingPhase(prisma as never, devices as never, lifecycle, blobs as never, config, lock as never);
  const touched = () => Object.values(prisma).flatMap((t) => (typeof t === 'function' ? [t] : Object.values(t))).reduce((n, f) => n + f.mock.calls.length, devices.getQuota.mock.calls.length + lock.mock.calls.length + blobs.removeWithProof.mock.calls.length);
  const moves = () => prisma.sample.updateMany.mock.calls.map(([a]) => ((a as { where: { id: { in: string[] } } }).where.id.in));
  const inFolder = () => samples.filter((s) => s.collectionId === 'session-cur').map((s) => s.id).sort();
  return { prisma, phase, ring, devices, sessions, jobs, samples, touched, moves, inFolder, job: jobs[0]!, session: sessions[0]! };
}
afterEach(() => (vi.restoreAllMocks(), (['ring', CLOSE_PHASE_MOVE] as const).forEach((p) => bindCloseStep(p, null))));

describe('фаза move под боевым ключом', () => {
  it('(1) ключ выключен, move привязан (предохранитель кольца снят) — ни ring, ни move не читают и не пишут ничего', async () => {
    const off = make({ live: false });
    [off.phase, off.ring].forEach((p) => p.onModuleInit());
    expect([hasCloseStep(CLOSE_PHASE_MOVE), await runPendingCloseJobs(NOW), await off.phase.runMovePhase(NOW), await off.ring.runRingPhase(NOW), off.touched()]).toEqual([true, {}, {}, {}, 0]);
    expect([off.job.phase, off.inFolder()]).toEqual(['move', []]);
    // Красный вход: тот же прибор с включённым ключом — шаги читают и пишут, ноль выше не пустой.
    const on = make();
    [on.phase, on.ring].forEach((p) => p.onModuleInit());
    expect(await runPendingCloseJobs(NOW)).toEqual({ ringsRun: 0, movesRun: 1 });
    expect([on.touched() > 0, on.job.phase, on.inFolder()]).toEqual([true, 'delete', ['p1', 's1', 's2']]);
  });

  it('успех: всё в папке сессии, фаза delete, счётчики под ключом move, прочие ключи outcomes целы', async () => {
    const m = make({ job: { status: 'retry', attempt: 1, nextAttemptAt: T(500) } });
    expect(await m.phase.runMovePhase(NOW)).toEqual({ movesRun: 1 });
    expect(m.job).toMatchObject({ phase: 'delete', status: 'pending', leaseUntil: null, lastError: null, outcomes: { selected: 2, ring: { evicted: 0 }, move: { moved: 3, notInBuffer: 0, noSpace: 0, chunks: 2 } } });
    expect(m.samples.map((s) => s.source)).toEqual(['move', 'move', 'move']);
    expect(m.session.pauseReason).toBe('awaiting_release');
  });

  it('(2) повтор после полного успеха — ноль переносов и без ошибки: следующий тик задание не видит, повтор того же задания везёт 0', async () => {
    const m = make();
    await m.phase.runMovePhase(NOW);
    expect([await m.phase.runMovePhase(T(601)), m.moves().length]).toEqual([{ movesRun: 0 }, 2]);
    // Итог потерян (сбой после переноса) — задание снова в move: всё «уже не в буфере», оператора переноса нет.
    Object.assign(m.job, { phase: 'move', outcomes: {} });
    expect(await m.phase.runMovePhase(T(602))).toEqual({ movesRun: 1 });
    expect([m.moves().length - 2, m.job.lastError, m.job.attempt, m.job.phase, (m.job.outcomes as Row).move]).toEqual([0, null, 0, 'delete', { moved: 0, notInBuffer: 3, noSpace: 0, chunks: 2 }]);
  });

  it('(4) отказ места — пауза no_space на сессии, задание в move, pending, лиз снят, не закрыто; хвост в буфере', async () => {
    const m = make({ limit: 20 }); // влезают p1 и s1, s2 — нет
    expect(await m.phase.runMovePhase(NOW)).toEqual({ movesRun: 1 });
    expect(m.session.pauseReason).toBe('no_space');
    expect(m.job).toMatchObject({ phase: 'move', status: 'pending', attempt: 0, leaseUntil: null, lastError: null, outcomes: { move: { moved: 2, notInBuffer: 0, noSpace: 1, chunks: 2 } } });
    expect(m.samples.filter((s) => s.collectionId === BUF).map((s) => s.id)).toEqual(['s2']);
  });

  it('(3) повтор после частичного — переносится ровно остаток; no_space снимается, счётчики накоплены', async () => {
    let limit = 20;
    const m = make({ samples: [buf('p1', 30), buf('s1', 10), buf('s2', 20)] });
    m.devices.getQuota.mockImplementation(async () => ({ userStorage: { limitBytes: limit, usedBytes: m.samples.filter((s) => s.collectionId !== BUF).length * 10 } }) as never);
    await m.phase.runMovePhase(NOW);
    limit = 1000; // человек освободил место
    expect(await m.phase.runMovePhase(T(601))).toEqual({ movesRun: 1 });
    expect(m.moves()).toEqual([['p1'], ['s1'], ['s2']]);
    expect([m.session.pauseReason, m.job.phase, (m.job.outcomes as Row).move]).toEqual(['awaiting_release', 'delete', { moved: 3, notInBuffer: 2, noSpace: 1, chunks: 4 }]);
  });

  it('(5) порядок: P раньше S при |P| ≠ |S| и обрыве места внутри S — P целиком, S префиксом; S старше P по времени', async () => {
    const [P, S] = [ids('p', 3), ids('s', 5)];
    // S записаны РАНЬШЕ P: смешай очередь в один кусок — старейшие первыми увезли бы S, а помеченные остались бы.
    const m = make({ limit: 50, pinned: P, selected: S, samples: [...S.map((id, i) => buf(id, i)), ...P.map((id, i) => buf(id, 100 + i))] });
    await m.phase.runMovePhase(NOW);
    expect(m.inFolder()).toEqual([...P, 's0000', 's0001']);
    expect([m.moves(), m.session.pauseReason, m.job.phase]).toEqual([[P, ['s0000', 's0001']], 'no_space', 'move']);
  });

  it('отказ места внутри P — S не трогается вовсе (выбранные не отнимают место у помеченных)', async () => {
    const m = make({ limit: 10, pinned: ['p1', 'p2'], selected: ['s1'], samples: [buf('p1', 30), buf('p2', 31), buf('s1', 1, 1)] });
    await m.phase.runMovePhase(NOW);
    expect([m.inFolder(), m.moves(), (m.job.outcomes as Row).move]).toEqual([['p1'], [['p1']], { moved: 1, notInBuffer: 0, noSpace: 1, chunks: 1 }]);
  });

  it('(6) рестарт с середины (П13): прежний лиз протух, часть увезена — переносится тот же остаток, итог как у непрерывного прогона', async () => {
    const whole = make();
    await whole.phase.runMovePhase(NOW);
    const m = make({ job: { leaseUntil: T(590) } });
    m.samples.find((s) => s.id === 'p1')!.collectionId = 'session-cur'; // упали после первого куска, до записи итога
    expect(await m.phase.runMovePhase(NOW)).toEqual({ movesRun: 1 });
    expect([m.moves(), m.inFolder(), m.job.phase]).toEqual([[['s1', 's2']], whole.inFolder(), 'delete']);
    // Красный вход: лиз ещё жив у соседа — задание не берётся, ни одного переноса.
    const held = make({ job: { leaseUntil: T(605) } });
    expect([await held.phase.runMovePhase(NOW), held.moves(), held.job.phase]).toEqual([{ movesRun: 0 }, [], 'move']);
  });

  it('(7) |P∪S| > 2000 — куски не длиннее 2000, P и S в разных кусках, каждый адрес один раз', async () => {
    const [P, S] = [ids('p', 100), ids('s', 2401)];
    const m = make({ pinned: P, selected: [...S, ...P.slice(0, 5)], samples: [...P, ...S].map((id, i) => buf(id, i % 500, 1)) });
    await m.phase.runMovePhase(NOW);
    expect(m.moves().map((c) => c.length)).toEqual([100, 2000, 401]);
    expect(m.prisma.sample.findMany.mock.calls.every(([a]) => (a as { where: { id: { in: string[] } } }).where.id.in.length <= 2000)).toBe(true);
    expect([m.inFolder().length, m.job.phase, (m.job.outcomes as Row).move]).toEqual([2501, 'delete', { moved: 2501, notInBuffer: 0, noSpace: 0, chunks: 3 }]);
  });

  it('(8) чужой лиз или изменённое задание во время переноса — условная запись не проходит, итог и пауза не пишутся', async () => {
    for (const steal of [{ leaseUntil: T(700) }, { phase: 'select' }]) {
      const m = make({ limit: 20, atQuota: (jobs) => Object.assign(jobs[0]!, steal) });
      await m.phase.runMovePhase(NOW);
      expect([m.job.outcomes, m.session.pauseReason, m.job.phase]).toEqual([{ selected: 2, ring: { evicted: 0 } }, 'awaiting_release', steal.phase ?? 'move']);
    }
  });

  it('ушедшая из буфера между планом и оператором (уборка, человек) — не тащится в папку, считается «нет в буфере»', async () => {
    const m = make();
    const read = m.prisma.sample.findMany.getMockImplementation()!;
    m.prisma.sample.findMany.mockImplementationOnce(async (a) => read(a).then((rows) => (m.samples.find((x) => x.id === 'p1')!.collectionId = 'mine', rows)));
    await m.phase.runMovePhase(NOW);
    expect([m.samples.find((x) => x.id === 'p1')!.collectionId, m.job.phase, (m.job.outcomes as Row).move]).toEqual(['mine', 'delete', { moved: 2, notInBuffer: 1, noSpace: 0, chunks: 2 }]);
  });

  it('сбой переноса — общий путь отказа: код в lastError, попытка, повтор; задание в move', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const m = make();
    m.devices.getQuota.mockRejectedValue(new TypeError('db at /secret/path'));
    await m.phase.runMovePhase(NOW);
    expect(m.job).toMatchObject({ phase: 'move', status: 'retry', attempt: 1, leaseUntil: null, lastError: 'move_failed:TypeError' });
  });
});
