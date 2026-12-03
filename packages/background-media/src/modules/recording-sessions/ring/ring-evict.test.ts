/**
 * Зубы вытеснения папки кольцом под боевым ключом (#2736 r1b, часть 2; M4 К5, К6, К8, К9). Prisma — подставная память: условия `where` исполняются, транзакция откатывает записанное, лиз, путь отказа, план и пометка — НАСТОЯЩИЕ.
 * Замок строк (`FOR UPDATE`) на памяти НЕ исполняется: порт подменён чтением тех же строк, а «гонка» — правкой таблицы в момент взятия замка. Сама блокировка против настоящей базы зубом не покрыта. Порчи, проверенные красным, — в описании PR.
 */
import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CLOSE_PHASE_MOVE, bindCloseStep, hasCloseStep, runPendingCloseJobs } from '../close/close-entry-points';
import { RecordingSessionDoorsService } from '../doors/recording-session-doors.service';
import { RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { evictSessionFolder, lockFolderSamples, type LockedSample } from './ring-evict';
import { RingPhase } from './ring.phase';

type Row = Record<string, unknown>;
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 2, 8, minutes));
const NOW = T(600);
const num = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (cond === null || cond instanceof Date || typeof cond !== 'object') return num(row[key]) === num(cond);
    const c = cond as { in?: unknown[]; not?: unknown; lt?: unknown };
    if (c.in) return c.in.includes(row[key]);
    if ('not' in c) return row[key] !== c.not;
    return row[key] != null && (num(row[key]) as number) < (num(c.lt) as number);
  });
}
function table(rows: Row[], defaults: Row = {}) {
  const hit = (where: Row) => rows.filter((r) => matches(r, where));
  const write = (where: Row, data: Row) => hit(where).map((r) => Object.assign(r, data));
  return {
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where).map((r) => ({ ...r })).sort((a, b) => String(a.id).localeCompare(String(b.id)))),
    findFirst: vi.fn(async ({ where }: { where: Row }) => hit(where)[0] ?? null),
    findUnique: vi.fn(async ({ where }: { where: Row }) => (hit(where)[0] ? { ...hit(where)[0] } : null)), // чтение — снимок, а не ссылка на строку
    count: vi.fn(async ({ where }: { where: Row }) => hit(where).length),
    create: vi.fn(async ({ data }: { data: Row }) => (rows.push({ id: `row-${rows.length + 1}`, ...defaults, ...data }), rows.at(-1)!)),
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => write(where, data)[0]!),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => ({ count: write(where, data).length })),
    deleteMany: vi.fn(async ({ where }: { where: Row }) => ({ count: hit(where).map((r) => rows.splice(rows.indexOf(r), 1)).length })),
  };
}

const sess = (id: string, closedAt: Date, over: Row = {}): Row => ({ id, deviceId: 'dev', state: 'closed', pauseReason: null, closedAt, folderCollectionId: `session-${id}`, folderEvictedAt: null, ...over });
const folder = (id: string, over: Row = {}): Row => ({ id, deviceId: 'dev', kind: 'system', systemKey: 'recording-session', ...over });
const smp = (id: string, collectionId: string, sizeBytes: number, over: Row = {}): Row => ({ id, deviceId: 'dev', collectionId, sizeBytes, storageRef: `blob/${id}`, notes: null, label: 'unlabeled', ...over });

/** Библиотека полна (1000 из 1000), в буфере 100 байт выбранного: кольцу нужно снять старейшую папку `v1`. */
function make(o: { live?: boolean; move?: boolean; job?: Row; atLock?: (m: ReturnType<typeof make>) => void; fileAction?: string } = {}) {
  const sessions = [sess('cur', T(500), { state: 'pause', pauseReason: 'awaiting_release', folderCollectionId: 'session-cur' }), sess('v2', T(20)), sess('v1', T(10))];
  const jobs: Row[] = [{ id: 'job-cur', sessionId: 'cur', phase: 'ring', status: 'pending', attempt: 0, nextAttemptAt: null, leaseUntil: null, selectedIds: ['a'], pinnedIds: [], outcomes: { selected: 1 }, ringSkipped: null, lastError: null, ...o.job }];
  const collections = [folder('session-cur'), folder('session-v1'), folder('session-v2'), folder('mine', { kind: 'user', systemKey: null })];
  const samples = [smp('a', '__buffer__', 100), smp('x1', 'session-v1', 300), smp('x2', 'session-v1', 300), smp('y1', 'session-v2', 350), smp('u1', 'mine', 50)];
  const [evictions, events]: [Row[], string[]] = [[], []];
  const tables = [sessions, jobs, collections, samples, evictions];
  const $transaction = vi.fn(async (fn: (tx: unknown) => unknown) => {
    const before = tables.map((rows) => rows.map((r) => ({ ...r })));
    return Promise.resolve(prisma).then(fn).catch((error: unknown) => { tables.forEach((rows, t) => rows.splice(0, rows.length, ...before[t]!)); throw error; });
  });
  const prisma = { recordingSession: table(sessions), recordingSessionCloseJob: table(jobs), collection: table(collections), sample: table(samples), sessionFolderEviction: table(evictions, { status: 'pending', attempt: 0, nextAttemptAt: null }), $transaction };
  const inFolder = (collectionId: string) => samples.filter((s) => s.collectionId === collectionId).map((s) => s.id);
  const lock = vi.fn(async (_tx: unknown, deviceId: string, collectionId: string) => {
    o.atLock?.(m);
    events.push(`lock:${collectionId}:writesBefore=${prisma.sample.deleteMany.mock.calls.length + prisma.collection.deleteMany.mock.calls.length}:snapshot=${(evictions.find((e) => e.collectionId === collectionId)?.sampleIds as string[]).join('+')}`);
    return samples.filter((s) => s.deviceId === deviceId && s.collectionId === collectionId).map((s) => ({ ...s })) as unknown as LockedSample[];
  });
  const blobs = { removeWithProof: vi.fn(async (ref: string) => (events.push(`file:${ref}:rowsLeft=${samples.filter((s) => s.storageRef === ref).length}`), { action: o.fileAction ?? 'removed', bytesFreed: 1 })) };
  const devices = { getQuota: vi.fn(async () => ({ userStorage: { limitBytes: 1000, usedBytes: samples.filter((s) => s.collectionId !== '__buffer__').reduce((n, s) => n + (s.sizeBytes as number), 0) } })) };
  // Исполнитель фазы `move` подставной: без него предохранитель держит кольцо выключенным.
  bindCloseStep(CLOSE_PHASE_MOVE, o.move === false ? null : async () => ({ moved: 1 }));
  const phase = new RingPhase(prisma as never, devices as never, new RecordingSessionLifecycleService(prisma as never), blobs as never, { SESSION_PURGE_LIVE_ENABLED: o.live !== false }, lock as never);
  const touched = () => Object.values(prisma).flatMap((t) => (typeof t === 'function' ? [t] : Object.values(t))).reduce((n, f) => n + f.mock.calls.length, lock.mock.calls.length + devices.getQuota.mock.calls.length);
  const m = { prisma, phase, lock, blobs, events, sessions, jobs, collections, samples, evictions, inFolder, touched, deps: { prisma: prisma as never, blobs: blobs as never, lock: lock as never } };
  return m;
}
const find = (rows: Row[], id: string) => rows.find((r) => r.id === id);
afterEach(() => (vi.restoreAllMocks(), bindCloseStep(CLOSE_PHASE_MOVE, null)));

describe('фаза ring под боевым ключом', () => {
  it('снимок до удаления, строки раньше файлов, папка снята целиком, фаза уходит в move; сосед не тронут', async () => {
    const m = make();
    expect(await m.phase.runRingPhase(NOW)).toEqual({ ringsRun: 1 });
    expect(m.events).toEqual(['lock:session-v1:writesBefore=0:snapshot=x1+x2', 'file:blob/x1:rowsLeft=0', 'file:blob/x2:rowsLeft=0']);
    expect([m.inFolder('session-v1'), find(m.collections, 'session-v1'), find(m.sessions, 'v1')!.folderEvictedAt]).toEqual([[], undefined, NOW]);
    expect([m.inFolder('session-v2'), m.inFolder('mine'), find(m.sessions, 'v2')!.folderEvictedAt]).toEqual([['y1'], ['u1'], null]);
    expect(m.evictions).toMatchObject([{ victimSessionId: 'v1', closeJobId: 'job-cur', collectionId: 'session-v1', sampleIds: ['x1', 'x2'], storageRefs: ['blob/x1', 'blob/x2'], status: 'succeeded' }]);
    expect(m.jobs[0]).toMatchObject({ phase: 'move', status: 'pending', leaseUntil: null, outcomes: { selected: 1, ring: { need: 100, satisfied: true, evicted: 1, deadLetter: 0 } } });
  });

  it('предохранитель: ключ включён, исполнитель move не привязан — ни чтения, ни записи, папки целы; предупреждение одно на процесс', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const m = make({ move: false });
    expect([await m.phase.runRingPhase(NOW), await m.phase.runRingPhase(T(601)), m.touched(), m.samples.length, m.collections.length, warn.mock.calls.length]).toEqual([{}, {}, 0, 5, 4, 1]);
    // Имя фазы одно: то, которым кольцо отправляет задание дальше, стоит в порядке тика последним и привязывается тем же именем.
    expect([CLOSE_PHASE_MOVE, hasCloseStep(CLOSE_PHASE_MOVE)]).toEqual(['move', false]);
    bindCloseStep(CLOSE_PHASE_MOVE, async () => ({ moved: 1 }));
    expect([hasCloseStep(CLOSE_PHASE_MOVE), await runPendingCloseJobs(NOW), await m.phase.runRingPhase(T(602)), m.jobs[0]!.phase]).toEqual([true, { moved: 1 }, { ringsRun: 1 }, CLOSE_PHASE_MOVE]);
  });

  it('порт замка: первым блокируется набор, затем пробы — порядок один', async () => {
    const sql: string[] = [];
    await lockFolderSamples({ $queryRaw: async (parts: TemplateStringsArray) => (sql.push(parts.join('?')), []) } as never, 'dev', 'session-v1');
    expect(sql.map((q) => [/FROM "(\w+)"/.exec(q)![1], q.endsWith('FOR UPDATE')])).toEqual([['Collection', true], ['Sample', true]]);
  });

  it('ключ выключен — ни чтения, ни записи', async () => {
    const m = make({ live: false });
    expect([await m.phase.runRingPhase(NOW), m.touched()]).toEqual([{}, 0]);
  });

  it('лиз перехвачен за время вытеснения — итог в задание не пишется, фаза и пауза прежние', async () => {
    const m = make({ atLock: (w) => void (w.jobs[0]!.leaseUntil = T(999)) });
    await m.phase.runRingPhase(NOW);
    expect([m.jobs[0]!.phase, m.jobs[0]!.outcomes, m.sessions[0]!.pauseReason, m.inFolder('session-v1')]).toEqual(['ring', { selected: 1 }, 'awaiting_release', []]);
  });

  it('проба помечена после снимка, до транзакции — жертва отменена, не удалено ничего, записана пропущенной; берётся следующая', async () => {
    const m = make({ atLock: (w) => void (find(w.samples, 'x2')!.notes = 'не удалять') });
    await m.phase.runRingPhase(NOW);
    expect([m.inFolder('session-v1'), !!find(m.collections, 'session-v1'), find(m.sessions, 'v1')!.folderEvictedAt]).toEqual([['x1', 'x2'], true, null]);
    expect(m.evictions.map((e) => [e.victimSessionId, e.status])).toEqual([['v1', 'skipped_pinned'], ['v2', 'succeeded']]);
    expect(m.blobs.removeWithProof.mock.calls).toEqual([['blob/y1']]);
    expect(m.jobs[0]).toMatchObject({ phase: 'move', ringSkipped: [{ victimSessionId: 'v1', collectionId: 'session-v1', pinnedCount: 1 }] });
  });

  it('набор строк разошёлся со снимком — не удалено ничего, попытка по политике; вынесенная проба и общий файл целы и после повтора', async () => {
    let moved = false;
    const m = make({ atLock: (w) => void (moved ||= !!Object.assign(find(w.samples, 'x2')!, { collectionId: 'mine' })) });
    m.samples.push(smp('copy', 'mine', 0, { storageRef: 'blob/x1' }));
    await m.phase.runRingPhase(NOW);
    expect([m.samples.length, !!find(m.collections, 'session-v1'), m.blobs.removeWithProof.mock.calls.length]).toEqual([6, true, 0]);
    expect(m.jobs[0]).toMatchObject({ phase: 'ring', status: 'retry', attempt: 1, lastError: 'ring_failed:RingSnapshotMismatch', leaseUntil: null });
    await m.phase.runRingPhase(new Date(NOW.getTime() + 2 * 3_600_000));
    expect([m.inFolder('session-v1'), m.inFolder('mine').sort(), m.blobs.removeWithProof.mock.calls.length]).toEqual([[], ['copy', 'u1', 'x2'], 0]);
    expect(m.evictions).toMatchObject([{ sampleIds: ['x1'], status: 'succeeded', outcomes: { 'blob/x1': { action: 'still_referenced' } } }]);
  });

  it('отказ удаления файла фазу не держит: строки сняты, долг — в строке вытеснения; повтор добирает файлы как already_absent', async () => {
    const m = make({ fileAction: 'failed' });
    await m.phase.runRingPhase(NOW);
    expect([m.jobs[0]!.phase, m.inFolder('session-v1'), m.evictions[0]!.status, m.evictions[0]!.attempt]).toEqual(['move', [], 'retry', 1]);
    const again = make({ fileAction: 'already_absent' });
    again.samples.splice(1, 3);
    Object.assign(find(again.sessions, 'v1')!, { folderEvictedAt: T(550) });
    again.evictions.push({ id: 'ev', deviceId: 'dev', victimSessionId: 'v1', collectionId: 'session-v1', sampleIds: ['x1', 'x2'], storageRefs: ['blob/x1', 'blob/x2'], status: 'pending', attempt: 0, nextAttemptAt: null });
    expect(await evictSessionFolder(again.deps, find(again.sessions, 'v1') as never, { id: 'job-cur' }, NOW)).toEqual({ result: 'evicted', fileStatus: 'succeeded' });
    expect([again.lock.mock.calls.length, again.prisma.sample.deleteMany.mock.calls.length, again.blobs.removeWithProof.mock.calls.length]).toEqual([0, 0, 2]);
    again.evictions[0]!.status = 'pending';
    await again.phase.runRingPhase(NOW);
    expect([again.evictions[0]!.status, again.blobs.removeWithProof.mock.calls.length, again.jobs[0]!.phase]).toEqual(['succeeded', 4, 'move']);
  });

  it('жертвы кончились — пауза «нет места», задание остаётся в ring; человек снял пометку — тик доводит и снимает паузу', async () => {
    const m = make();
    m.samples.filter((s) => ['x1', 'y1'].includes(s.id as string)).forEach((s) => (s.label = 'drone'));
    await m.phase.runRingPhase(NOW);
    expect([m.sessions[0]!.pauseReason, m.jobs[0]!.phase, m.jobs[0]!.status, m.samples.length, m.evictions.length]).toEqual(['no_space', 'ring', 'pending', 5, 0]);
    expect((m.jobs[0]!.outcomes as { ring: Row }).ring).toMatchObject({ satisfied: false, evicted: 0, skippedPinned: [{ victimSessionId: 'v1' }, { victimSessionId: 'v2' }] });
    find(m.samples, 'y1')!.label = 'unlabeled';
    await m.phase.runRingPhase(T(601));
    expect([m.sessions[0]!.pauseReason, m.jobs[0]!.phase, m.inFolder('session-v2'), m.inFolder('session-v1')]).toEqual(['awaiting_release', 'move', [], ['x1', 'x2']]);
  });

  it('набор человека не снимается, даже если на него указывает строка сессии или он лежит по адресу папки', async () => {
    const m = make();
    Object.assign(find(m.sessions, 'v1')!, { folderCollectionId: 'mine' });
    expect(await evictSessionFolder(m.deps, find(m.sessions, 'v1') as never, { id: 'job-cur' }, NOW)).toEqual({ result: 'not_session_folder' });
    expect([m.evictions.length, m.lock.mock.calls.length, m.samples.length]).toEqual([0, 0, 5]);
    Object.assign(find(m.collections, 'session-v2')!, { kind: 'user', systemKey: null });
    await expect(evictSessionFolder(m.deps, find(m.sessions, 'v2') as never, { id: 'job-cur' }, NOW)).rejects.toThrow('не папка сессии');
    expect([m.inFolder('session-v2'), !!find(m.collections, 'session-v2'), find(m.sessions, 'v2')!.folderEvictedAt, m.blobs.removeWithProof.mock.calls.length]).toEqual([['y1'], true, null, 0]);
  });

  it('условие «ещё в этой папке» в самом удалении: замок вернул устаревшую строку — отказ и откат, ни одна проба не удалена', async () => {
    const m = make();
    const stale = m.samples.filter((s) => s.collectionId === 'session-v1').map((s) => ({ ...s }));
    const lock = async () => (Object.assign(find(m.samples, 'x2')!, { collectionId: 'mine' }), stale);
    await expect(evictSessionFolder({ ...m.deps, lock: lock as never }, find(m.sessions, 'v1') as never, { id: 'job-cur' }, NOW)).rejects.toThrow('меньше, чем в снимке');
    expect([m.samples.length, !!find(m.samples, 'x2'), !!find(m.collections, 'session-v1'), find(m.sessions, 'v1')!.folderEvictedAt]).toEqual([5, true, true, null]);
  });

  it('отказ снятия строк после исчерпания повторов под паузой «нет места» — «закрытие не удалось» вместе с dead_letter, ничего не удалено; «Повторить» запускает заново', async () => {
    const ID = '11111111-1111-4111-8111-111111111111';
    const m = make({ job: { sessionId: ID, status: 'retry', attempt: 4 }, atLock: () => { throw new TypeError('lock timeout at /secret'); } });
    Object.assign(m.sessions[0]!, { id: ID, pauseReason: 'no_space' });
    await m.phase.runRingPhase(NOW);
    expect([m.jobs[0]!.status, m.jobs[0]!.attempt, m.jobs[0]!.lastError, m.sessions[0]!.pauseReason, m.samples.length]).toEqual(['dead_letter', 5, 'ring_failed:TypeError', 'close_failed', 5]);
    m.prisma.recordingSession.findFirst.mockResolvedValueOnce({ ...m.sessions[0], closeJob: { ...m.jobs[0] } });
    expect(await new RecordingSessionDoorsService(m.prisma as never, { SESSION_PURGE_LIVE_ENABLED: true }).resolve('dev', ID, 'retry', NOW)).toMatchObject({ ok: true, effect: 'restarted' });
    expect([m.sessions[0]!.pauseReason, m.jobs[0]!.phase, m.jobs[0]!.status, m.jobs[0]!.attempt]).toEqual(['awaiting_release', 'ring', 'pending', 0]);
  });
});
