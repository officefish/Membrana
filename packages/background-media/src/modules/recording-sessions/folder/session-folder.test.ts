/**
 * Зубы папки сессии (#2736 r1a; M4 К1, К2). Prisma — подставная память: условия `where` исполняются, транзакция
 * откатывает всё записанное при отказе, лиз берёт НАСТОЯЩИЙ `claimCloseJob`, отказ идёт НАСТОЯЩИМ `failCloseJob`.
 * Порчи, проверенные красным, — в описании PR.
 */
import 'reflect-metadata';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { bindCloseStep, runPendingCloseJobs } from '../close/close-entry-points';
import { RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { SessionFolderConflictError, ensureSessionFolder, isSessionFolderOf, sessionFolderId, sessionFolderName } from './session-folder';
import { SessionFolderPhase } from './session-folder.phase';

type Row = Record<string, unknown>;
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 2, 8, minutes));
const NOW = T(90);
const num = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (key === 'deviceId_id') return matches(row, cond as Row);
    if (cond === null || cond instanceof Date || typeof cond !== 'object') return num(row[key]) === num(cond);
    const c = cond as { in?: unknown[]; lt?: unknown };
    if (c.in) return c.in.includes(row[key]);
    return row[key] !== null && row[key] !== undefined && (num(row[key]) as number) < (num(c.lt) as number);
  });
}

function table(rows: Row[]) {
  const hit = (where: Row) => rows.filter((r) => matches(r, where));
  return {
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where)),
    findUnique: vi.fn(async ({ where }: { where: Row }) => hit(where)[0] ?? null),
    create: vi.fn(async ({ data }: { data: Row }) => (rows.push({ ...data }), data)),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => ({ count: hit(where).map((r) => Object.assign(r, data)).length })),
  };
}

const POLICY = { enabled: true, durationMinutes: 60, selectionLimit: 2, criterion: 'loudness-over-floor' };
const OUTCOMES = { selected: 2, pinned: 1, remainder: 4, selectionMode: 'measured' };
const sess = (id: string, over: Row = {}): Row => ({ id, deviceId: 'dev', seq: 7, state: 'pause', pauseReason: 'awaiting_release', startedAt: T(0), closedAt: T(60), policySnapshot: POLICY, folderCollectionId: null, ...over });
const job = (sessionId: string, over: Row = {}): Row => ({ id: `job-${sessionId}`, sessionId, phase: 'folder', status: 'pending', attempt: 0, nextAttemptAt: null, leaseUntil: null, outcomes: OUTCOMES, lastError: null, ...over });
const folder = (sessionId: string, over: Row = {}): Row => ({ id: `session-${sessionId}`, deviceId: 'dev', name: 'x', kind: 'system', systemKey: 'recording-session', ...over });

function make(o: { sessions?: Row[]; jobs?: Row[]; collections?: Row[]; live?: boolean }) {
  const tables = [o.sessions ?? [], o.jobs ?? [], o.collections ?? []] as const;
  const [sessions, jobs, collections] = tables;
  // Транзакция как у базы: отказ внутри откатывает и правки строк, и созданные строки.
  const $transaction = vi.fn(async (fn: (tx: unknown) => unknown) => {
    const before = tables.map((rows) => rows.map((r) => ({ ...r })));
    try {
      return await fn(prisma);
    } catch (error) {
      tables.forEach((rows, t) => rows.splice(0, rows.length, ...before[t]!));
      throw error;
    }
  });
  const prisma = { recordingSession: table(sessions), recordingSessionCloseJob: table(jobs), collection: table(collections), $transaction };
  const phase = new SessionFolderPhase(prisma as never, new RecordingSessionLifecycleService(prisma as never), { SESSION_PURGE_LIVE_ENABLED: o.live === true });
  const calls = () => [prisma.recordingSession, prisma.recordingSessionCloseJob, prisma.collection].flatMap((t) => Object.values(t)).reduce((n, f) => n + f.mock.calls.length, $transaction.mock.calls.length);
  return { prisma, phase, calls, sessions, jobs, collections };
}

afterEach(() => bindCloseStep('folder', null));

describe('адрес, признак, подпись — чистые функции', () => {
  it('адрес детерминирован и различает сессии; у набора человека (случайный UUID) адрес признак не пройдёт', () => {
    expect([sessionFolderId('s1'), sessionFolderId('s1')]).toEqual(['session-s1', 'session-s1']);
    expect(new Set(['s1', 's2', 's10', 's1 '].map(sessionFolderId)).size).toBe(4);
    const userRow = { id: '5f0c1f6e-3a0e-4d8e-9b39-0f6d6a3d2c11', deviceId: 'dev', kind: 'user', systemKey: null };
    expect(isSessionFolderOf(userRow, { id: userRow.id, deviceId: 'dev' })).toBe(false);
  });

  it('строгий признак: чужой systemKey, адрес другой сессии, kind user, чужой прибор — все отвергнуты', () => {
    const s = { id: 's1', deviceId: 'dev' };
    const ok = { id: 'session-s1', deviceId: 'dev', kind: 'system', systemKey: 'recording-session' };
    expect(isSessionFolderOf(ok, s)).toBe(true);
    expect(isSessionFolderOf({ ...ok, systemKey: 'tariff-dataset' }, s)).toBe(false);
    expect(isSessionFolderOf({ ...ok, systemKey: null }, s)).toBe(false);
    expect(isSessionFolderOf({ ...ok, id: 'session-s2' }, s)).toBe(false);
    expect(isSessionFolderOf({ ...ok, kind: 'user' }, s)).toBe(false);
    expect(isSessionFolderOf({ ...ok, deviceId: 'dev-2' }, s)).toBe(false);
  });

  it('подпись: N = выбранные + помеченные, M — всё закрытие; даты в UTC без локали; нечитаемый счёт не выдумывается', () => {
    const s = { seq: 7, startedAt: T(0), closedAt: T(60), policySnapshot: POLICY };
    expect(sessionFolderName(s, { outcomes: OUTCOMES })).toBe('Сессия №7 · 2026-12-02 08:00–09:00 UTC · 3 из 7 · loudness-over-floor');
    expect(sessionFolderName({ ...s, closedAt: T(16 * 60 + 5) }, { outcomes: OUTCOMES })).toContain('2026-12-02 08:00–2026-12-03 00:05 UTC');
    expect(sessionFolderName(s, { outcomes: { selected: 2, pinned: '1' } })).toContain(' · ? из ? · ');
  });
});

describe('ensureSessionFolder', () => {
  it('дважды — одна строка с тем же адресом, связь стоит; подпись при повторе не переписывается', async () => {
    const w = make({ sessions: [sess('s1')] });
    const first = await ensureSessionFolder(w.prisma as never, w.sessions[0] as never, job('s1') as never);
    const second = await ensureSessionFolder(w.prisma as never, w.sessions[0] as never, job('s1', { outcomes: null }) as never);
    expect([first, second]).toEqual([{ collectionId: 'session-s1', created: true }, { collectionId: 'session-s1', created: false }]);
    expect(w.collections).toEqual([{ id: 'session-s1', deviceId: 'dev', name: 'Сессия №7 · 2026-12-02 08:00–09:00 UTC · 3 из 7 · loudness-over-floor', kind: 'system', systemKey: 'recording-session' }]);
    expect(w.sessions[0]!.folderCollectionId).toBe('session-s1');
  });

  it('сбой между строкой и связью (строка есть, связи нет) — повтор дописывает связь без второй строки', async () => {
    const w = make({ sessions: [sess('s1')], collections: [folder('s1')] });
    await ensureSessionFolder(w.prisma as never, w.sessions[0] as never, job('s1') as never);
    expect([w.collections.length, w.sessions[0]!.folderCollectionId]).toEqual([1, 'session-s1']);
    expect(w.prisma.collection.create).not.toHaveBeenCalled();
  });

  it('одна транзакция: запись связи упала — созданной строки папки не остаётся', async () => {
    const w = make({ sessions: [sess('s1')] });
    w.prisma.recordingSession.updateMany.mockRejectedValueOnce(new Error('db down'));
    await expect(ensureSessionFolder(w.prisma as never, w.sessions[0] as never, job('s1') as never)).rejects.toThrow('db down');
    expect([w.collections, w.sessions[0]!.folderCollectionId]).toEqual([[], null]);
  });

  it.each([{ systemKey: 'tariff-dataset' }, { kind: 'user', systemKey: null }])('конфликт: адрес занят чужой строкой %j — именованный отказ, ничего не перезаписано и не связано', async (over) => {
    const foreign = folder('s1', { name: 'чужая', ...over });
    const w = make({ sessions: [sess('s1')], collections: [{ ...foreign }] });
    const error = await ensureSessionFolder(w.prisma as never, w.sessions[0] as never, job('s1') as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SessionFolderConflictError);
    expect(error).toMatchObject({ name: 'SessionFolderConflictError', reason: 'foreign_collection' });
    expect([w.collections, w.sessions[0]!.folderCollectionId]).toEqual([[foreign], null]);
  });

  it('сессия уже связана с другим набором — отказ, связь не переписана, строка папки не создана', async () => {
    const w = make({ sessions: [sess('s1', { folderCollectionId: 'other' })] });
    await expect(ensureSessionFolder(w.prisma as never, w.sessions[0] as never, job('s1') as never)).rejects.toMatchObject({ reason: 'foreign_link' });
    expect([w.collections, w.sessions[0]!.folderCollectionId]).toEqual([[], 'other']);
  });

  it('повтор при уже стоящей СВОЕЙ связи — created = false, строка одна, связь та же, отказа нет', async () => {
    const w = make({ sessions: [sess('s1', { folderCollectionId: 'session-s1' })], collections: [folder('s1')] });
    await expect(ensureSessionFolder(w.prisma as never, w.sessions[0] as never, job('s1') as never)).resolves.toEqual({ collectionId: 'session-s1', created: false });
    expect([w.collections, w.sessions[0]!.folderCollectionId]).toEqual([[folder('s1')], 'session-s1']);
  });

  it('чужая связь: строки по адресу папки не было до вызова и нет после отказа (счёт строк 0 → 0), связь не тронута', async () => {
    const w = make({ sessions: [sess('s1', { folderCollectionId: 'other' })], collections: [folder('s2')] });
    const atAddress = () => w.collections.filter((c) => c.deviceId === 'dev' && c.id === sessionFolderId('s1')).length;
    expect(atAddress()).toBe(0);
    await expect(ensureSessionFolder(w.prisma as never, w.sessions[0] as never, job('s1') as never)).rejects.toBeInstanceOf(SessionFolderConflictError);
    expect(w.prisma.collection.create).toHaveBeenCalledTimes(1); // строка создавалась внутри транзакции — её снял откат
    expect([atAddress(), w.collections.length, w.sessions[0]!.folderCollectionId]).toEqual([0, 1, 'other']);
  });
});

describe('исполнитель фазы folder', () => {
  it('ключ выключен — ни одного чтения и ни одной записи, счётчиков нет', async () => {
    const w = make({ sessions: [sess('s1')], jobs: [job('s1')] });
    expect([await w.phase.runFolderPhase(NOW), w.calls()]).toEqual([{}, 0]);
    expect(w.jobs[0]).toMatchObject({ phase: 'folder', status: 'pending', leaseUntil: null });
  });

  it('ключ включён: waiting_live не трогается вовсе; pending — папка, связь и фаза ring ровно один раз; повтор — no-op', async () => {
    const w = make({ live: true, sessions: [sess('dry', { pauseReason: 'live_off' }), sess('s1')], jobs: [job('dry', { status: 'waiting_live' }), job('s1')] });
    const dry = JSON.stringify([w.sessions[0], w.jobs[0]]);
    expect(await w.phase.runFolderPhase(NOW)).toEqual({ foldersRun: 1 });
    expect(JSON.stringify([w.sessions[0], w.jobs[0]])).toBe(dry);
    expect(w.collections.map((c) => [c.id, c.kind, c.systemKey])).toEqual([['session-s1', 'system', 'recording-session']]);
    expect(w.sessions[1]!.folderCollectionId).toBe('session-s1');
    expect(w.jobs[1]).toMatchObject({ phase: 'ring', status: 'pending', attempt: 0, leaseUntil: null, lastError: null });
    const after = JSON.stringify([w.sessions, w.jobs, w.collections]);
    expect(await w.phase.runFolderPhase(T(200))).toEqual({ foldersRun: 0 });
    expect(JSON.stringify([w.sessions, w.jobs, w.collections])).toBe(after);
  });

  it('устаревшая копия: после лиза задание оказалось waiting_live или под чужим лизом — папки нет, фаза на месте', async () => {
    const w = make({ live: true, sessions: [sess('s1'), sess('held')], jobs: [job('s1'), job('held', { leaseUntil: T(95) })] });
    w.prisma.recordingSessionCloseJob.findMany.mockResolvedValueOnce([{ ...w.jobs[0] }, { ...w.jobs[1] }] as never);
    Object.assign(w.jobs[0]!, { status: 'waiting_live' });
    expect(await w.phase.runFolderPhase(NOW)).toEqual({ foldersRun: 0 });
    expect([w.collections, w.jobs.map((j) => [j.phase, j.status, j.leaseUntil])]).toEqual([[], [['folder', 'waiting_live', null], ['folder', 'pending', T(95)]]]);
  });

  it('пропуск после взятого лиза лиз снимает: сессия уже не «ждёт освобождения» — лиз был взят и снят, папки нет', async () => {
    const w = make({ live: true, sessions: [sess('s1', { pauseReason: 'close_failed' })], jobs: [job('s1')] });
    expect(await w.phase.runFolderPhase(NOW)).toEqual({ foldersRun: 0 });
    const leases = w.prisma.recordingSessionCloseJob.updateMany.mock.calls.map(([arg]) => (arg as { data: Row }).data.leaseUntil);
    expect(leases).toEqual([new Date(NOW.getTime() + 600_000), null]);
    expect([w.jobs[0]!.leaseUntil, w.jobs[0]!.phase, w.collections]).toEqual([null, 'folder', []]);
  });

  it('отказ создания: общий путь отказа — попытка, срок, код без текста; фаза не двигается; исчерпание — dead_letter и «закрытие не удалось»', async () => {
    const taken = () => folder('s1', { systemKey: 'tariff-dataset' });
    const w = make({ live: true, sessions: [sess('s1')], jobs: [job('s1')], collections: [taken()] });
    expect(await w.phase.runFolderPhase(NOW)).toEqual({ foldersRun: 1 });
    expect(w.jobs[0]).toMatchObject({ phase: 'folder', status: 'retry', attempt: 1, leaseUntil: null, nextAttemptAt: new Date(NOW.getTime() + 3_600_000), lastError: 'folder_failed:SessionFolderConflictError' });
    expect([w.sessions[0]!.pauseReason, w.sessions[0]!.folderCollectionId, w.collections]).toEqual(['awaiting_release', null, [taken()]]);
    expect(await w.phase.runFolderPhase(T(100))).toEqual({ foldersRun: 0 }); // до срока повтора не берётся
    const last = make({ live: true, sessions: [sess('s1')], jobs: [job('s1', { status: 'retry', attempt: 4, nextAttemptAt: T(80) })], collections: [taken()] });
    await last.phase.runFolderPhase(NOW);
    expect([last.jobs[0]!.phase, last.jobs[0]!.status, last.sessions[0]!.pauseReason]).toEqual(['folder', 'dead_letter', 'close_failed']);
  });

  it('точка входа тика: шаг папки идёт после выборки; при выключенном ключе счётчики тика не меняются', async () => {
    const order: string[] = [];
    bindCloseStep('select', async () => (order.push('select'), { jobsRun: 1 }));
    for (const live of [false, true]) {
      const w = make({ live, sessions: [sess('s1')], jobs: [job('s1')] });
      bindCloseStep('folder', (now) => (order.push('folder'), w.phase.runFolderPhase(now)));
      expect(await runPendingCloseJobs(NOW)).toEqual(live ? { jobsRun: 1, foldersRun: 1 } : { jobsRun: 1 });
    }
    expect(order).toEqual(['select', 'folder', 'select', 'folder']);
    bindCloseStep('select', null);
  });
});
