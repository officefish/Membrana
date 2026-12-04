/**
 * Зубы закрытия сессии в сухом ходе (#2736 m2, часть 1). Prisma — подставная память: условия `where` исполняются,
 * лиз берёт НАСТОЯЩИЙ `claimCloseJob`, пометку судит НАСТОЯЩИЙ `isPinnedByHuman`. Измеритель подставной (ответ
 * задаёт зуб), отбор — порядок по `deltaDb`: компараторы витрины проверены своими зубами.
 * Порчи, проверенные красным: `>=` вместо `>` на нижней границе окна → «границы окна»; нижняя граница из
 * `startedAt` вместо `closedAt` предыдущей → «вторая сессия»; сортировка отказа по возрастанию → «отказ замера»;
 * снять проверку фазы задания → «повтор тика — no-op»; ключ всегда включён → «live_off / waiting_live»;
 * помеченные только из окна → «помеченная до включения — в помеченных»; звать измеритель и на пустом наборе →
 * оба зуба «пустой набор кандидатов»; положить в строку остатка `createdAt` → «форма снимка остатка».
 * Проверочный проход (порчи и их красные зубы — в описании PR): отказ без транзакции, лечение пары выключено,
 * объём `0` принят, запись сессии после проигранной гонки, счёт попыток из копии до лиза, текст ошибки в задании.
 * Повторное включение (слово владельца 03.12): граница всегда `closedAt` предыдущей → «нижняя граница окна» и
 * «записи при выключенных сессиях».
 */
import 'reflect-metadata';

import { afterEach, describe, expect, it, vi } from 'vitest';

const measure = vi.hoisted(() => ({ loud: {} as Record<string, number>, refuse: false, calls: [] as unknown[][] }));
vi.mock('@membrana/plugin-handlers', async (orig) => {
  const real = await orig<typeof import('@membrana/plugin-handlers')>();
  type Loud = { sampleId: string; deltaDb: number };
  return {
    ...real,
    measureSampleSet: async (...args: unknown[]) => {
      measure.calls.push(args);
      const ids = args[3] as string[];
      if (ids.includes('boom')) throw new Error('blob unreadable');
      // Как настоящий измеритель: пустой набор — отказ `empty-set`. Исполнитель обязан до него не доходить.
      if (ids.length === 0) return { candidates: [], refusal: { reason: 'empty-set', detail: 'набор проб пуст — мерить нечего' } };
      if (measure.refuse) return { candidates: [], refusal: { reason: 'nothing-decodable', detail: 'ни одна не раскодировалась' } };
      return { candidates: ids.filter((id) => id in measure.loud).map((sampleId) => ({ sampleId, deltaDb: measure.loud[sampleId] })), refusal: null };
    },
    selectChartList: (c: Loud[], _criterion: string, volume: number) => ({ picks: [...c].sort((a, b) => b.deltaDb - a.deltaDb).slice(0, volume), refusal: null }),
  };
});

import { RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { bindCloseRunner, runPendingCloseJobs } from './close-entry-points';
import { RecordingSessionCloseRunner } from './recording-session-close.runner';
import { pickSelection, remainderOf, sessionLowerBound, splitSessionBuffer, type BufferRow } from './session-close-plan';

type Row = Record<string, unknown>;
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 2, 8, minutes));
const NOW = T(90);
const num = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (cond === null || cond instanceof Date || typeof cond !== 'object') return num(row[key]) === num(cond);
    const c = cond as { not?: unknown; lt?: unknown; lte?: unknown };
    if ('not' in c) return row[key] !== c.not;
    if (row[key] === null || row[key] === undefined) return false;
    return 'lte' in c ? (num(row[key]) as number) <= (num(c.lte) as number) : (num(row[key]) as number) < (num(c.lt) as number);
  });
}

function table(rows: Row[]) {
  const hit = (where: Row) => rows.filter((r) => matches(r, where));
  return {
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where)),
    findFirst: vi.fn(async ({ where }: { where: Row }) => hit(where).sort((a, b) => (b.seq as number) - (a.seq as number))[0] ?? null),
    findUnique: vi.fn(async ({ where }: { where: Row }) => hit(where)[0] ?? null),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      return { count: hit(where).map((r) => Object.assign(r, data)).length };
    }),
  };
}

const POLICY = { enabled: true, durationMinutes: 60, selectionLimit: 2, criterion: 'loudness-over-floor' };
const sess = (id: string, seq: number, over: Row = {}): Row => ({ id, deviceId: 'dev', seq, state: 'pause', pauseReason: 'awaiting_release', startedAt: T(0), closedAt: T(60), policySnapshot: POLICY, selectionMode: null, ...over });
const job = (sessionId: string, over: Row = {}): Row => ({ id: `job-${sessionId}`, sessionId, phase: 'select', status: 'pending', attempt: 0, nextAttemptAt: null, leaseUntil: null, selectedIds: [], pinnedIds: [], storageRefs: [], outcomes: null, lastError: null, ...over });
const smp = (id: string, at: Date, over: Row = {}): Row => ({ id, deviceId: 'dev', collectionId: '__buffer__', createdAt: at, storageRef: `blob/${id}`, notes: null, label: 'unlabeled', ...over });
const ref = (id: string) => ({ id, storageRef: `blob/${id}` });

/** Буфер первой сессии: включение T(0), закрытие T(60). */
const firstBuffer = () => [
  smp('old', T(-30)), smp('oldKeep', T(-20), { notes: 'не удалять' }),
  smp('a', T(10)), smp('b', T(20)), smp('c', T(30)), smp('d', T(40)), smp('lab', T(50), { label: 'drone' }), smp('edge', T(60)), smp('pause', T(61)),
];

function make(o: { sessions: Row[]; jobs: Row[]; samples: Row[]; live?: boolean; devices?: Row[] }) {
  const noWrite = () => ({ create: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() });
  const [sampleWriters, collection] = [noWrite(), noWrite()];
  const sample = { ...sampleWriters, findMany: table(o.samples).findMany };
  // Транзакция как у базы: отказ внутри откатывает всё, что она успела записать в сессии и задания.
  const $transaction = vi.fn(async (fn: (tx: unknown) => unknown) => {
    const before = [o.sessions, o.jobs].map((rows) => rows.map((r) => ({ ...r })));
    try {
      return await fn(prisma);
    } catch (error) {
      [o.sessions, o.jobs].forEach((rows, t) => rows.forEach((r, i) => Object.assign(r, before[t]![i])));
      throw error;
    }
  });
  const prisma = { recordingSession: table(o.sessions), recordingSessionCloseJob: table(o.jobs), sample, collection, device: { findMany: vi.fn(async () => []), findUnique: table(o.devices ?? []).findUnique }, $transaction };
  const lifecycle = new RecordingSessionLifecycleService(prisma as never);
  const runner = new RecordingSessionCloseRunner(prisma as never, {} as never, lifecycle, { SESSION_PURGE_LIVE_ENABLED: o.live === true });
  const sampleWrites = () => [...Object.values(sampleWriters), ...Object.values(collection)].reduce((n, f) => n + f.mock.calls.length, 0);
  return { runner, lifecycle, sampleWrites, prisma, ...o };
}

afterEach(() => {
  Object.assign(measure, { loud: {}, refuse: false, calls: [] });
  bindCloseRunner(null);
});

describe('окно, помеченные, остаток, выборка — чистые функции', () => {
  const row = (id: string, at: Date, pinned = false): BufferRow => ({ id, createdAt: at, storageRef: `blob/${id}`, pinned });

  it('границы окна: createdAt == t(k-1) — вне кандидатов, == tk — внутри; запись паузы не видна нигде', () => {
    const rows = [row('prevEdge', T(60)), row('in', T(61)), row('edge', T(120)), row('pause', T(121)), row('pinnedPause', T(125), true)];
    const { scope, pinned, candidates } = splitSessionBuffer(rows, { lowerBound: T(60), closedAt: T(120) });
    expect(candidates.map((r) => r.id)).toEqual(['in', 'edge']);
    expect(pinned).toEqual([]);
    expect(remainderOf(scope, ['in']).map((r) => r.id)).toEqual(['prevEdge', 'edge']);
  });

  it('первая сессия: запись до включения — в остатке и не кандидат; помеченная до включения — в помеченных, не в остатке', () => {
    const { scope, pinned, candidates } = splitSessionBuffer([row('old', T(-5)), row('oldKeep', T(-4), true), row('a', T(1))], { lowerBound: T(0), closedAt: T(60) });
    expect([candidates.map((r) => r.id), pinned.map((r) => r.id)]).toEqual([['a'], ['oldKeep']]);
    expect(remainderOf(scope, ['a'])).toEqual([ref('old')]);
  });

  it('выборка: ровно объём по рангу, без ранга не выбирается; отказ замера — последние N по createdAt, «без замера»', () => {
    const rows = [row('a', T(1)), row('b', T(2)), row('c', T(3)), row('d', T(4))];
    const ordered = { kind: 'ordered' as const, ranks: new Map([['c', 0], ['a', 1], ['b', 2]]), measureSkipped: 1, roundsUnordered: 0 };
    expect(pickSelection(rows, ordered, 2)).toEqual({ selectedIds: ['c', 'a'], selectionMode: 'measured' });
    expect(pickSelection(rows, ordered, 9).selectedIds).toEqual(['c', 'a', 'b']);
    const refused = { kind: 'measure-refused' as const, reason: 'nothing-decodable' as const, detail: 'x' };
    expect(pickSelection(rows, refused, 2)).toEqual({ selectedIds: ['d', 'c'], selectionMode: 'unmeasured' });
  });

  it('нижняя граница окна: повторное включение после закрытия предыдущей — отметка включения; иначе closedAt предыдущей', () => {
    expect(sessionLowerBound(T(0), T(2), T(3))).toEqual(T(2)); // выключали после T(0), включили в T(2)
    expect(sessionLowerBound(T(60), T(-10), T(70))).toEqual(T(60)); // подряд: включены раньше закрытия предыдущей
    expect(sessionLowerBound(null, T(0), T(0))).toEqual(T(0)); // первая сессия
    expect(sessionLowerBound(T(60), null, T(70))).toEqual(T(60)); // отметки нет
    expect(sessionLowerBound(T(60), T(100), T(70))).toEqual(T(60)); // включение уже после старта этой сессии окно не двигает
  });
});

describe('исполнитель: сухой ход первой сессии', () => {
  it('пишет выборку, помеченные и снимок остатка; ключ выключен → live_off / waiting_live; ни одной записи в пробы и наборы', async () => {
    measure.loud = { a: 5, b: 9, c: 7, edge: 1 }; // d измеритель пропустил
    const w = make({ sessions: [sess('s1', 1)], jobs: [job('s1')], samples: firstBuffer() });
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 1 });
    expect(measure.calls).toHaveLength(1);
    expect(measure.calls[0]!.slice(1)).toEqual(['dev', '__buffer__', ['a', 'b', 'c', 'd', 'edge']]);
    expect(w.jobs[0]).toMatchObject({
      phase: 'folder', status: 'waiting_live', leaseUntil: null, attempt: 0, selectedIds: ['b', 'c'], pinnedIds: ['oldKeep', 'lab'],
      storageRefs: [ref('old'), ref('a'), ref('d'), ref('edge')],
      outcomes: { selected: 2, pinned: 2, remainder: 4, selectionMode: 'measured', measureSkipped: 1, roundsUnordered: 0, refusal: null },
    });
    expect(w.sessions[0]).toMatchObject({ state: 'pause', pauseReason: 'live_off', selectionMode: 'measured' });
    expect(JSON.stringify(w.jobs)).not.toContain('pause');
    expect(w.sampleWrites()).toBe(0);
  });

  it('объём — из снимка политики сессии; отказ замера целиком → последние N, «без замера», закрытие не падает', async () => {
    measure.loud = { a: 5, b: 9, c: 7, edge: 1 };
    const one = make({ sessions: [sess('s1', 1, { policySnapshot: { ...POLICY, selectionLimit: 1 } })], jobs: [job('s1')], samples: firstBuffer() });
    await one.runner.runPendingCloseJobs(NOW);
    expect(one.jobs[0]).toMatchObject({ selectedIds: ['b'], outcomes: { selected: 1, remainder: 5 } });
    measure.refuse = true;
    const w = make({ sessions: [sess('s1', 1)], jobs: [job('s1')], samples: firstBuffer() });
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 1 });
    expect(w.jobs[0]).toMatchObject({ phase: 'folder', status: 'waiting_live', attempt: 0, lastError: null, selectedIds: ['edge', 'd'], pinnedIds: ['oldKeep', 'lab'] });
    expect(w.jobs[0]!.outcomes).toMatchObject({ selectionMode: 'unmeasured', remainder: 4, refusal: { reason: 'nothing-decodable', detail: 'ни одна не раскодировалась' } });
    expect(w.sessions[0]).toMatchObject({ pauseReason: 'live_off', selectionMode: 'unmeasured' });
  });

  it('вторая сессия: нижняя граница — closedAt предыдущей, а не свой startedAt', async () => {
    measure.loud = { gap: 3, in: 2 };
    const sessions = [sess('s1', 1, { state: 'closed', pauseReason: null }), sess('s2', 2, { startedAt: T(70), closedAt: T(120) })];
    // Сессии подряд: включены задолго до закрытия предыдущей — запись паузы после её закрытия остаётся кандидатом.
    const w = make({ sessions, jobs: [job('s2')], devices: [{ id: 'dev', sessionEnabledAt: T(-10) }], samples: [smp('prevEdge', T(60)), smp('gap', T(65)), smp('in', T(80)), smp('pause', T(121))] });
    await w.runner.runPendingCloseJobs(T(130));
    expect(w.jobs[0]).toMatchObject({ selectedIds: ['gap', 'in'], storageRefs: [ref('prevEdge')] });
  });

  it('записи при выключенных сессиях: не кандидаты, уходят в остаток; помеченная — в помеченные', async () => {
    measure.loud = { off: 9, in: 2 }; // запись «при выключенных» громче — по старой границе заняла бы место
    const sessions = [sess('s1', 1, { state: 'closed', pauseReason: null }), sess('s2', 2, { startedAt: T(70), closedAt: T(120), policySnapshot: { ...POLICY, selectionLimit: 1 } })];
    const samples = [smp('off', T(65)), smp('offKeep', T(66), { notes: 'не удалять' }), smp('in', T(80))];
    const w = make({ sessions, jobs: [job('s2')], devices: [{ id: 'dev', sessionEnabledAt: T(70) }], samples });
    await w.runner.runPendingCloseJobs(T(130));
    expect(w.jobs[0]).toMatchObject({ selectedIds: ['in'], pinnedIds: ['offKeep'], storageRefs: [ref('off')] });
  });

  it.each([
    ['в окне только помеченные', () => [smp('old', T(-30)), smp('keep', T(10), { notes: 'keep' }), smp('lab', T(20), { label: 'not_drone' }), smp('pause', T(61))], ['keep', 'lab'], [ref('old')]],
    ['до closedAt в буфере нет ничего', () => [smp('pause', T(61))], [], []],
  ])('пустой набор кандидатов (%s): измеритель не зовётся, закрытие без отказа и без пометки «без замера»', async (_name, samples, pinnedIds, storageRefs) => {
    const w = make({ sessions: [sess('s1', 1)], jobs: [job('s1')], samples: samples() });
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 1 });
    expect(measure.calls).toEqual([]);
    expect(w.jobs[0]).toMatchObject({ phase: 'folder', status: 'waiting_live', attempt: 0, lastError: null, selectedIds: [], pinnedIds, storageRefs });
    expect(w.jobs[0]!.outcomes).toEqual({ selected: 0, pinned: pinnedIds.length, remainder: storageRefs.length, selectionMode: 'measured', measureSkipped: 0, roundsUnordered: 0, refusal: null });
    expect(w.sessions[0]).toMatchObject({ pauseReason: 'live_off', selectionMode: 'measured' });
  });

  it('форма снимка остатка: каждая строка — ровно { id, storageRef }, без времени, пометки и иных ключей', async () => {
    measure.loud = { a: 5, b: 9, c: 7, edge: 1 };
    const w = make({ sessions: [sess('s1', 1)], jobs: [job('s1')], samples: firstBuffer() });
    await w.runner.runPendingCloseJobs(NOW);
    const refs = w.jobs[0]!.storageRefs as Record<string, unknown>[];
    expect(refs).toEqual([ref('old'), ref('a'), ref('d'), ref('edge')]);
    for (const entry of refs) expect(Object.keys(entry).sort()).toEqual(['id', 'storageRef']);
  });
});

describe('исполнитель: ключ, повтор тика, отказ', () => {
  it('ключ включён → пауза «ждёт освобождения», задание pending в фазе folder; повтор тика над заданием за начальной фазой — no-op', async () => {
    measure.loud = { a: 5 };
    for (const live of [true, false]) {
      const w = make({ sessions: [sess('s1', 1)], jobs: [job('s1')], samples: firstBuffer(), live });
      await w.runner.runPendingCloseJobs(NOW);
      if (live) expect([w.sessions[0]!.pauseReason, w.jobs[0]!.status, w.jobs[0]!.phase]).toEqual(['awaiting_release', 'pending', 'folder']);
      const after = JSON.stringify([w.sessions, w.jobs]);
      expect(await w.runner.runPendingCloseJobs(T(200))).toEqual({ jobsRun: 0 });
      expect(JSON.stringify([w.sessions, w.jobs])).toBe(after);
      expect(measure.calls).toHaveLength(live ? 1 : 2);
    }
  });

  it('отказ задания: attempt + 1, причина и срок повтора, лиз снят; следующее задание исполняется; до срока и под чужим лизом — не берётся', async () => {
    measure.loud = { ok: 4 };
    const sessions = [sess('bad', 1, { deviceId: 'dev-bad' }), sess('good', 1), sess('held', 1, { deviceId: 'dev-held' })];
    const samples = [smp('boom', T(5), { deviceId: 'dev-bad' }), smp('ok', T(5))];
    const w = make({ sessions, jobs: [job('bad'), job('good'), job('held', { leaseUntil: T(95) })], samples });
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 2 });
    expect(w.jobs[0]).toMatchObject({ phase: 'select', status: 'retry', attempt: 1, leaseUntil: null, nextAttemptAt: new Date(NOW.getTime() + 3_600_000), selectedIds: [] });
    expect(w.jobs[0]!.lastError).toBe('select_failed:Error');
    expect(w.sessions[0]).toMatchObject({ pauseReason: 'awaiting_release', selectionMode: null });
    expect(w.jobs[1]).toMatchObject({ phase: 'folder', selectedIds: ['ok'] });
    expect(w.jobs[2]).toMatchObject({ phase: 'select', attempt: 0, leaseUntil: T(95) });
    expect(await w.runner.runPendingCloseJobs(T(100))).toEqual({ jobsRun: 1 }); // «held»: лиз истёк; «bad» ждёт срока
    expect(w.jobs[0]!.attempt).toBe(1);
  });

  it('попытки исчерпаны → dead_letter и пауза «закрытие не удалось»; дальше задание не берётся', async () => {
    const w = make({ sessions: [sess('bad', 1)], jobs: [job('bad', { status: 'retry', attempt: 4, nextAttemptAt: T(80) })], samples: [smp('boom', T(5))] });
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 1 });
    expect(w.jobs[0]).toMatchObject({ phase: 'select', status: 'dead_letter', attempt: 5, nextAttemptAt: null, leaseUntil: null });
    expect(w.sessions[0]).toMatchObject({ state: 'pause', pauseReason: 'close_failed' });
    expect([await w.runner.runPendingCloseJobs(T(900)), w.sampleWrites()]).toEqual([{ jobsRun: 0 }, 0]);
  });
});

describe('исполнитель: проверочный проход (#2736)', () => {
  const lastTry = { status: 'retry', attempt: 4, nextAttemptAt: T(80) };

  it('исчерпание: запись паузы упала после «dead_letter» — не записано ничего; следующий прогон доводит обе записи', async () => {
    const w = make({ sessions: [sess('bad', 1)], jobs: [job('bad', lastTry)], samples: [smp('boom', T(5))] });
    w.prisma.recordingSession.updateMany.mockImplementationOnce(async () => Promise.reject(new Error('db gone')));
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 0 });
    expect(w.jobs[0]).toMatchObject({ ...lastTry, phase: 'select', lastError: null });
    expect(w.sessions[0]!.pauseReason).toBe('awaiting_release');
    expect(await w.runner.runPendingCloseJobs(T(101))).toEqual({ jobsRun: 1 }); // лиз упавшей попытки истёк
    expect([w.jobs[0]!.status, w.jobs[0]!.attempt, w.sessions[0]!.pauseReason]).toEqual(['dead_letter', 5, 'close_failed']);
  });

  it('застрявшая пара «ждёт освобождения + dead_letter» лечится следующим прогоном: пауза «закрытие не удалось», задание не тронуто', async () => {
    const dead = { status: 'dead_letter', attempt: 5, lastError: 'select_failed:Error' };
    const w = make({ sessions: [sess('stuck', 1)], jobs: [job('stuck', dead)], samples: [smp('a', T(5))] });
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 0 });
    expect(w.sessions[0]).toMatchObject({ state: 'pause', pauseReason: 'close_failed', selectionMode: null });
    expect([w.jobs[0], measure.calls]).toEqual([job('stuck', dead), []]);
  });

  it.each([
    ['closedAt пуст', { closedAt: null }],
    ...[undefined, 0, -1, Number.NaN, '2', 1.5].map((selectionLimit) => [`объём ${String(selectionLimit)}`, { policySnapshot: { ...POLICY, selectionLimit } }] as [string, Row]),
    ['критерий вне словаря', { policySnapshot: { ...POLICY, criterion: 'loudest' } }],
    ['снимка политики нет', { policySnapshot: null }],
  ])('нечитаемая сессия (%s) — отказ задания обычным путём, выборка не пишется', async (_name, over) => {
    measure.loud = { a: 5, b: 9 };
    const w = make({ sessions: [sess('s1', 1, over)], jobs: [job('s1')], samples: [smp('a', T(10)), smp('b', T(20))] });
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 1 });
    expect(w.jobs[0]).toEqual(job('s1', { status: 'retry', attempt: 1, nextAttemptAt: new Date(NOW.getTime() + 3_600_000), lastError: 'select_failed:Error' }));
    expect([w.sessions[0]!.pauseReason, w.sessions[0]!.selectionMode, measure.calls]).toEqual(['awaiting_release', null, []]);
  });

  it('проигранная гонка после расчёта плана: задание уже не в начальной фазе — ни выборка, ни сессия не пишутся', async () => {
    measure.loud = { a: 5 };
    const w = make({ sessions: [sess('s1', 1)], jobs: [job('s1')], samples: [smp('a', T(10))] });
    const read = w.prisma.sample.findMany.getMockImplementation()!;
    w.prisma.sample.findMany.mockImplementationOnce(async (args) => {
      Object.assign(w.jobs[0]!, { phase: 'folder', status: 'waiting_live', selectedIds: ['theirs'] }); // сосед записал свой план
      return read(args);
    });
    expect(await w.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 1 });
    expect(w.jobs[0]).toMatchObject({ phase: 'folder', selectedIds: ['theirs'], outcomes: null });
    expect(w.sessions[0]).toMatchObject({ pauseReason: 'awaiting_release', selectionMode: null });
  });

  it('устаревшая копия задания: срок повтора соседа не игнорируется, а счёт попыток идёт от строки под лизом', async () => {
    const stale = job('bad'); // прочитано до лиза: pending, attempt 0
    const waiting = make({ sessions: [sess('bad', 1)], jobs: [job('bad', { status: 'retry', attempt: 2, nextAttemptAt: T(150) })], samples: [smp('boom', T(5))] });
    waiting.prisma.recordingSessionCloseJob.findUnique.mockImplementationOnce(async () => stale);
    expect(await waiting.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 0 });
    expect([waiting.jobs[0], measure.calls]).toEqual([job('bad', { status: 'retry', attempt: 2, nextAttemptAt: T(150) }), []]); // и лиз возвращён

    const due = make({ sessions: [sess('bad', 1)], jobs: [job('bad', { status: 'retry', attempt: 2, nextAttemptAt: T(80) })], samples: [smp('boom', T(5))] });
    due.prisma.recordingSessionCloseJob.findUnique.mockImplementationOnce(async () => stale);
    expect(await due.runner.runPendingCloseJobs(NOW)).toEqual({ jobsRun: 1 });
    expect(due.jobs[0]).toMatchObject({ status: 'retry', attempt: 3, nextAttemptAt: new Date(NOW.getTime() + 4 * 3_600_000) });
  });

  it('причина отказа хранится без текста ошибки: путь файла из сообщения в задание не попадает', async () => {
    const w = make({ sessions: [sess('s1', 1)], jobs: [job('s1')], samples: [smp('a', T(10))] });
    w.prisma.sample.findMany.mockImplementationOnce(async () => Promise.reject(new TypeError("ENOENT: no such file, open '/data/blobs/dev/a.wav'")));
    await w.runner.runPendingCloseJobs(NOW);
    expect(w.jobs[0]!.lastError).toBe('select_failed:TypeError');
    expect(JSON.stringify(w.jobs)).not.toMatch(/blobs|\.wav|ENOENT/);
  });
});

describe('точка входа тика', () => {
  it('исполнитель не привязан — тик счётчиков не меняет; привязан — тик зовёт его после своих шагов и отдаёт jobsRun', async () => {
    measure.loud = { a: 5 };
    const w = make({ sessions: [sess('s1', 1)], jobs: [job('s1')], samples: firstBuffer() });
    expect(await runPendingCloseJobs(NOW)).toEqual({});
    expect(await w.lifecycle.tick(NOW)).not.toHaveProperty('jobsRun');
    w.runner.onModuleInit();
    expect(await w.lifecycle.tick(NOW)).toMatchObject({ opened: 0, errors: 0, jobsRun: 1 });
    expect(w.sessions[0]!.pauseReason).toBe('live_off');
  });
});
