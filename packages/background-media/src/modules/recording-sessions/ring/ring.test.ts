/**
 * Зубы кольца сессий в сухом ходе (#2736 r1b, часть 1; M4 К3, К4, К6, К7). Prisma — подставная память: условия `where`
 * исполняются, пометку судит НАСТОЯЩИЙ `isPinnedByHuman`, признак папки — НАСТОЯЩИЙ `isSessionFolderOf`.
 * Порчи, проверенные красным, — в описании PR.
 */
import 'reflect-metadata';

import { Logger, NotFoundException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { bindCloseStep, runPendingCloseJobs } from '../close/close-entry-points';
import { RecordingSessionDoorsService } from '../doors/recording-session-doors.service';
import { RingDryStep } from './ring-dry.step';
import { planRing, type RingCandidate, type RingInput } from './ring-plan';

type Row = Record<string, unknown>;
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 2, 8, minutes));
const NOW = T(600);
const ISO = NOW.toISOString();

const folderRow = (sessionId: string, over: Row = {}) => ({ id: `session-${sessionId}`, deviceId: 'dev', kind: 'system', systemKey: 'recording-session' as string | null, ...over });
const cand = (id: string, closedAt: Date | null, sizes: number[], over: Partial<RingCandidate> = {}, pinned: number[] = []): RingCandidate => ({
  session: { id, deviceId: 'dev', closedAt, folderCollectionId: `session-${id}` },
  collection: folderRow(id),
  samples: sizes.map((sizeBytes, i) => ({ sizeBytes, pinned: pinned.includes(i) })),
  ...over,
});
const input = (over: Partial<RingInput>): RingInput => ({ currentSessionId: 'cur', wantedIds: ['a', 'b'], bufferSamples: [{ id: 'a', sizeBytes: 60 }, { id: 'b', sizeBytes: 40 }], quota: { limitBytes: 1000, usedBytes: 950 }, candidates: [], ...over });

describe('planRing — чистый план', () => {
  it('need — только пробы, ещё лежащие в буфере, каждая один раз; free — из полей квоты как даны', () => {
    // `moved` уже перенесена (в буфере её нет), `a` и выбрана, и помечена, `stray` в буфере, но сессии не принадлежит.
    const plan = planRing(input({ wantedIds: ['a', 'b', 'moved', 'a'], bufferSamples: [{ id: 'a', sizeBytes: 60 }, { id: 'b', sizeBytes: 40 }, { id: 'stray', sizeBytes: 500 }], quota: { limitBytes: 1000, usedBytes: 300 } }));
    expect(plan).toEqual({ need: 100, free: 700, freeAfter: 700, satisfied: true, taken: [], skippedPinned: [] });
  });

  it('жертвы — по closedAt, при равенстве по id, при любом порядке входа; остановка, как только need <= free', () => {
    const victims = [cand('s3', T(30), [30]), cand('s1', T(10), [20]), cand('s2b', T(20), [10]), cand('s2a', T(20), [20]), cand('s4', T(40), [999])];
    for (const candidates of [victims, [...victims].reverse()]) {
      const plan = planRing(input({ candidates }));
      expect(plan.taken.map((t) => [t.victimSessionId, t.bytes])).toEqual([['s1', 20], ['s2a', 20], ['s2b', 10]]);
      expect(plan).toMatchObject({ need: 100, free: 50, freeAfter: 100, satisfied: true, skippedPinned: [] });
    }
  });

  it('папка с одной помеченной пробой пропускается целиком, берётся следующая; жертвы кончились — satisfied: false', () => {
    const plan = planRing(input({ candidates: [cand('s1', T(10), [500, 500], {}, [1]), cand('s2', T(20), [30, 10])] }));
    expect(plan.skippedPinned).toEqual([{ victimSessionId: 's1', collectionId: 'session-s1', pinnedCount: 1 }]);
    expect(plan.taken).toEqual([{ victimSessionId: 's2', collectionId: 'session-s2', sampleCount: 2, bytes: 40 }]);
    expect([plan.freeAfter, plan.satisfied]).toEqual([90, false]);
  });

  it('жертвой не бывают: текущая сессия, набор человека по адресу сессии, чужая папка, сессия без строки набора или без closedAt', () => {
    const candidates = [
      cand('cur', T(1), [900]),
      cand('usr', T(2), [900], { collection: folderRow('usr', { kind: 'user', systemKey: null }) }),
      cand('alien', T(3), [900], { collection: folderRow('other') }),
      cand('tariff', T(4), [900], { collection: folderRow('tariff', { systemKey: 'tariff-dataset' }) }),
      cand('gone', T(5), [900], { collection: null }),
      cand('open', null, [900]),
    ];
    expect(planRing(input({ candidates }))).toMatchObject({ taken: [], skippedPinned: [], satisfied: false, freeAfter: 50 });
  });

  it('перебор квоты: наружу free не ниже нуля, а счёт идёт по сырой разности; пустой need ничего не вытесняет', () => {
    const over = { limitBytes: 1000, usedBytes: 1030 };
    expect(planRing(input({ quota: over, candidates: [cand('s1', T(10), [100]), cand('s2', T(20), [100])] }))).toMatchObject({ free: 0, freeAfter: 170, satisfied: true, taken: [{ victimSessionId: 's1' }, { victimSessionId: 's2' }] });
    expect(planRing(input({ quota: over, wantedIds: [], candidates: [cand('s1', T(10), [100])] }))).toMatchObject({ need: 0, free: 0, satisfied: true, taken: [] });
  });

  it('перебор квоты при непустом need: жертв хватает ровно — satisfied true и freeAfter по сырой арифметике; на байт меньше — false', () => {
    const over = { limitBytes: 1000, usedBytes: 1030 };
    expect(planRing(input({ quota: over, candidates: [cand('s1', T(10), [130])] }))).toMatchObject({ need: 100, free: 0, freeAfter: 100, satisfied: true, taken: [{ victimSessionId: 's1', bytes: 130 }] });
    expect(planRing(input({ quota: over, candidates: [cand('s1', T(10), [129])] }))).toMatchObject({ need: 100, free: 0, freeAfter: 99, satisfied: false, taken: [{ victimSessionId: 's1', bytes: 129 }] });
  });

  it('дубли в wantedIds need не удваивают; нулевая квота без жертв — satisfied false; пустая папка берётся с нулём байт, цикл идёт дальше', () => {
    expect(planRing(input({ wantedIds: ['a', 'b', 'b', 'a', 'a'] }))).toMatchObject({ need: 100, free: 50 });
    expect(planRing(input({ quota: { limitBytes: 0, usedBytes: 0 } }))).toEqual({ need: 100, free: 0, freeAfter: 0, satisfied: false, taken: [], skippedPinned: [] });
    const plan = planRing(input({ candidates: [cand('s1', T(10), [60]), cand('empty', T(5), [])] }));
    expect(plan.taken).toEqual([{ victimSessionId: 'empty', collectionId: 'session-empty', sampleCount: 0, bytes: 0 }, { victimSessionId: 's1', collectionId: 'session-s1', sampleCount: 1, bytes: 60 }]);
    expect([plan.freeAfter, plan.satisfied]).toEqual([110, true]);
  });
});

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (cond instanceof Date) return row[key] instanceof Date && (row[key] as Date).getTime() === cond.getTime();
    if (cond === null || typeof cond !== 'object') return row[key] === cond;
    const c = cond as { in?: unknown[]; not?: unknown };
    return c.in ? c.in.includes(row[key]) : row[key] !== c.not;
  });
}
const WRITERS = ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'] as const;
function table(rows: Row[]) {
  const hit = (where: Row) => rows.filter((r) => matches(r, where));
  const writers = Object.fromEntries(WRITERS.map((w) => [w, vi.fn()])) as Record<(typeof WRITERS)[number], ReturnType<typeof vi.fn>>;
  return {
    ...writers,
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where).map((r) => ({ ...r }))),
    findUnique: vi.fn(async ({ where }: { where: Row }) => hit(where)[0] ?? null),
    findFirst: vi.fn(async ({ where }: { where: Row }) => hit(where)[0] ?? null),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => ({ count: hit(where).map((r) => Object.assign(r, data)).length })),
  };
}
const calls = (t: ReturnType<typeof table>, names: readonly string[] = Object.keys(t)) => names.reduce((n, k) => n + (t as never as Record<string, ReturnType<typeof vi.fn>>)[k]!.mock.calls.length, 0);

const sess = (id: string, over: Row = {}): Row => ({ id, deviceId: 'dev', seq: 1, state: 'closed', pauseReason: null, closeReason: 'duration', selectionMode: 'measured', startedAt: T(0), closedAt: T(60), folderCollectionId: `session-${id}`, folderEvictedAt: null, ...over });
const smp = (id: string, collectionId: string, sizeBytes: number, over: Row = {}): Row => ({ id, deviceId: 'dev', collectionId, sizeBytes, notes: null, label: 'unlabeled', ...over });
const OUTCOMES = { selected: 2, pinned: 1, remainder: 4, selectionMode: 'measured' };
const job = (over: Row = {}): Row => ({ id: 'job-cur', sessionId: 'cur', phase: 'folder', status: 'waiting_live', attempt: 0, nextAttemptAt: null, leaseUntil: null, selectedIds: ['a', 'b'], pinnedIds: ['p', 'moved'], storageRefs: [], outcomes: { ...OUTCOMES }, ringSkipped: null, lastError: null, createdAt: T(61), updatedAt: T(62), ...over });

/** Прибор: текущая сессия в пробной паузе и четыре закрытые: с заметкой, с меткой, чистая и «папка» — набор человека. */
function make(o: { live?: boolean; quota?: () => unknown; jobs?: Row[] } = {}) {
  const sessions = [sess('cur', { seq: 9, state: 'pause', pauseReason: 'live_off', closedAt: T(500), folderCollectionId: null }), sess('note', { closedAt: T(10) }), sess('label', { closedAt: T(20) }), sess('clean', { closedAt: T(30) }), sess('usr', { closedAt: T(5) })];
  const collections = [folderRow('note'), folderRow('label'), folderRow('clean'), folderRow('usr', { kind: 'user', systemKey: null })] as Row[];
  const samples = [
    smp('a', '__buffer__', 60), smp('b', '__buffer__', 40), smp('p', '__buffer__', 50), smp('moved', 'session-cur', 70), smp('later', '__buffer__', 999),
    smp('n1', 'session-note', 400), smp('n2', 'session-note', 400, { notes: 'Хранить до среды' }), smp('l1', 'session-label', 400, { label: 'drone' }),
    smp('c1', 'session-clean', 80), smp('c2', 'session-clean', 30), smp('u1', 'session-usr', 5000),
  ];
  const jobs = o.jobs ?? [job()];
  const prisma = { recordingSession: table(sessions), recordingSessionCloseJob: table(jobs), collection: table(collections), sample: table(samples), sessionFolderEviction: table([]) };
  const getQuota = vi.fn(async () => (o.quota ? o.quota() : { userStorage: { usedBytes: 9900, limitBytes: 10_000, backend: 'server' } }));
  const step = new RingDryStep(prisma as never, { getQuota } as never, { SESSION_PURGE_LIVE_ENABLED: o.live === true });
  const foreignWrites = () => calls(prisma.sample, WRITERS) + calls(prisma.collection, WRITERS) + calls(prisma.sessionFolderEviction) + calls(prisma.recordingSession, WRITERS);
  return { prisma, step, jobs, getQuota, foreignWrites };
}
const RING = {
  need: 150, free: 100, freeAfter: 210, satisfied: true, plannedAt: ISO,
  taken: [{ victimSessionId: 'clean', collectionId: 'session-clean', sampleCount: 2, bytes: 110 }],
  skippedPinned: [{ victimSessionId: 'note', collectionId: 'session-note', pinnedCount: 1 }, { victimSessionId: 'label', collectionId: 'session-label', pinnedCount: 1 }],
};

afterEach(() => (vi.restoreAllMocks(), (['select', 'ring_plan', 'folder'] as const).forEach((phase) => bindCloseStep(phase, null))));

describe('сухой шаг кольца', () => {
  it('пишет план только в строку задания: помеченные заметкой и меткой пропущены, набор человека не тронут, фаза и статус те же', async () => {
    const m = make();
    expect(await m.step.runRingPlans(NOW)).toEqual({ ringPlans: 1 });
    expect(m.jobs[0]).toMatchObject({ phase: 'folder', status: 'waiting_live', attempt: 0, outcomes: { ...OUTCOMES, ring: RING }, ringSkipped: RING.skippedPinned });
    expect(m.foreignWrites()).toBe(0);
    expect(m.prisma.recordingSessionCloseJob.updateMany).toHaveBeenCalledTimes(1);
  });

  it('задание изменили между чтением и записью — план не пишется и не считается, чужое поле цело; следующий тик пишет план, поле цело', async () => {
    let racing = true;
    const m = make({ quota: () => {
      if (racing) Object.assign(m.jobs[0]!, { outcomes: { ...(m.jobs[0]!.outcomes as Row), foreign: 'kept' }, updatedAt: T(63) });
      return { userStorage: { usedBytes: 9900, limitBytes: 10_000 } };
    } });
    expect([await m.step.runRingPlans(NOW), m.jobs[0]!.outcomes, m.jobs[0]!.ringSkipped]).toEqual([{ ringPlans: 0 }, { ...OUTCOMES, foreign: 'kept' }, null]);
    racing = false;
    expect([await m.step.runRingPlans(NOW), m.jobs[0]!.outcomes]).toEqual([{ ringPlans: 1 }, { ...OUTCOMES, foreign: 'kept', ring: RING }]);
  });

  it('выбранная и одновременно помеченная проба в need входит один раз', async () => {
    const m = make({ jobs: [job({ pinnedIds: ['p', 'moved', 'a', 'b'] })] });
    await m.step.runRingPlans(NOW);
    expect((m.jobs[0]!.outcomes as { ring: Row }).ring.need).toBe(150);
  });

  it('повтор — no-op без чтения квоты; задание в другой фазе или статусе не трогается', async () => {
    const m = make({ jobs: [job(), job({ id: 'j2', sessionId: 'note', phase: 'select' }), job({ id: 'j3', sessionId: 'label', status: 'pending' })] });
    await m.step.runRingPlans(NOW);
    expect(await m.step.runRingPlans(T(700))).toEqual({ ringPlans: 0 });
    expect([m.getQuota.mock.calls.length, m.prisma.recordingSessionCloseJob.updateMany.mock.calls.length]).toEqual([1, 1]);
    expect(m.jobs.map((j) => (j.outcomes as Row).ring !== undefined)).toEqual([true, false, false]);
    expect((m.jobs[0]!.outcomes as { ring: { plannedAt: string } }).ring.plannedAt).toBe(ISO);
  });

  it('боевой ключ включён — сухой шаг не читает и не пишет ничего', async () => {
    const m = make({ live: true });
    expect(await m.step.runRingPlans(NOW)).toEqual({});
    expect(Object.values(m.prisma).reduce((n, t) => n + calls(t), m.getQuota.mock.calls.length)).toBe(0);
  });

  it('квоты нет — в задании код, закрытие не падает; прочий сбой — только код в lastError, следующий тик считает заново', async () => {
    const none = make({ quota: () => Promise.reject(new NotFoundException('Device dev not found')) });
    await none.step.runRingPlans(NOW);
    expect(none.jobs[0]).toMatchObject({ status: 'waiting_live', lastError: null, ringSkipped: [], outcomes: { ...OUTCOMES, ring: { unavailable: 'quota_unavailable' } } });
    let broken = true;
    const m = make({ quota: () => (broken ? Promise.reject(new TypeError('db at /secret/path')) : { userStorage: { usedBytes: 0, limitBytes: 10_000 } }) });
    expect(await m.step.runRingPlans(NOW)).toEqual({ ringPlans: 0 });
    expect(m.jobs[0]).toMatchObject({ phase: 'folder', status: 'waiting_live', attempt: 0, outcomes: OUTCOMES, lastError: 'ring_plan_failed:TypeError' });
    broken = false;
    expect(await m.step.runRingPlans(NOW)).toEqual({ ringPlans: 1 });
    expect(m.foreignWrites() + none.foreignWrites()).toBe(0);
  });

  it('потолок сбоев: пять сбоев — конечная запись, шестой тик молчит; успех после двух сбоев пишет план как обычно', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    let failing = true;
    const quota = () => (failing ? Promise.reject(new TypeError('db')) : { userStorage: { usedBytes: 9900, limitBytes: 10_000 } });
    const [dead, healed] = [make({ quota }), make({ quota })];
    for (let tick = 0; tick < 6; tick += 1) await dead.step.runRingPlans(NOW).then(() => (tick < 2 ? healed.step.runRingPlans(NOW) : null));
    expect([warn.mock.calls.length, dead.getQuota.mock.calls.length, dead.prisma.recordingSessionCloseJob.updateMany.mock.calls.length]).toEqual([5 + 2, 5, 5]); // предупреждений: пять у исчерпанного и два у второго задания
    expect(dead.jobs[0]).toMatchObject({ phase: 'folder', status: 'waiting_live', outcomes: { ...OUTCOMES, ringPlanFailures: 5, ring: { unavailable: 'ring_plan_failed' } } });
    failing = false;
    expect([await healed.step.runRingPlans(NOW), healed.jobs[0]!.outcomes]).toEqual([{ ringPlans: 1 }, { ...OUTCOMES, ringPlanFailures: 2, ring: RING }]);
  });

  it('шаг стоит в порядке тика сразу после выборки и до папки', async () => {
    const order: string[] = [];
    (['folder', 'ring_plan', 'select'] as const).forEach((phase) => bindCloseStep(phase, async () => (order.push(phase), { [phase]: 1 })));
    expect(await runPendingCloseJobs(NOW)).toEqual({ select: 1, ring_plan: 1, folder: 1 });
    expect(order).toEqual(['select', 'ring_plan', 'folder']);
  });
});

describe('дверь состояния: счёт кольца и фраза', () => {
  const door = async (jobOver: Row, sessionOver: Row = {}) => {
    const m = make({ jobs: [job(jobOver)] });
    const current = { ...sess('cur', { seq: 9, state: 'pause', pauseReason: 'live_off', closedAt: T(500), ...sessionOver }), closeJob: m.jobs[0] };
    const prisma = { recordingSession: { findFirst: async () => current } };
    return new RecordingSessionDoorsService(prisma as never, { SESSION_PURGE_LIVE_ENABLED: false }).current('dev', NOW);
  };
  const outcomes = (ring: unknown) => ({ outcomes: { ...OUTCOMES, ring } });

  it('показывает только счёт: ни адресов сессий и наборов, ни байтов папок; фраза — с числами плана', async () => {
    const view = await door(outcomes(RING));
    expect((view as { job: { outcomes: Row } }).job.outcomes.ring).toEqual({ planned: 1, skippedPinned: 2, evicted: 0, deadLetter: 0, satisfied: true });
    expect(JSON.stringify(view)).not.toMatch(/clean|session-|victimSessionId|collectionId|bytes|110|plannedAt/);
    expect(view.message).toMatch(/ничего не перенесено и не удалено.* было бы удалено папок старых сессий: 1; пропущено из-за помеченных записей: 2\.$/);
    expect((await door(outcomes({ ...RING, satisfied: false }))).message).toMatch(/помеченных записей: 2\. Места в библиотеке не хватило бы даже после этого\.$/);
    expect((await door(outcomes({ ...RING, taken: [], skippedPinned: [] }))).message).toMatch(/старые сессии удалять не пришлось бы\.$/);
  });

  it('фраза о кольце — только при посчитанном плане и только в пробной паузе', async () => {
    const plain = await door({});
    for (const view of [await door(outcomes({ unavailable: 'quota_unavailable' })), await door(outcomes(RING), { pauseReason: 'close_failed' })]) expect(view.message).not.toMatch(/старых сессий|старые сессии/);
    expect([(plain as { job: { outcomes: Row } }).job.outcomes.ring, plain.message.includes('старых сессий')]).toEqual([null, false]);
    expect(plain.message).toMatch(/^Пробный режим/);
  });
});
