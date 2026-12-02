/**
 * Зубы закрытия по полному буферу и предиката «освобождение подтверждено» (#2736 m2, часть 2). Prisma — подставная
 * память с исполняемыми условиями `where`; порог судит НАСТОЯЩИЙ `stopDecision`, захват — настоящая служба тика.
 * Порчи, проверенные красным: снять `closeRequestReason: null` из условия просьбы → «вторая просьба время не двигает»
 * и «чужая причина не перезаписывается»; снять `state: running` → «сессия в паузе — no-op»; `>=` вместо `>` в
 * предикате → «проба ровно на границе»; снять из предиката «выбранная в буфере» → «даже если время позже границы»;
 * порог `warn` вместо `stop` → «ниже порога — тишина»; снять пропуск истёкшего срока → «срок против порога».
 */
import 'reflect-metadata';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecordingSessionLifecycleService } from '../lifecycle/recording-session-lifecycle.service';
import { BufferFullCloseRequester, bindBufferThresholdStep, releaseConfirmed, requestCloseOnBufferFull, requestCloseOnFullBuffers, RECORDING_SESSION_SYSTEM_KEY } from './buffer-full-close';

type Row = Record<string, unknown>;
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 2, 8, minutes));
const POLICY = { enabled: true, durationMinutes: 240, selectionLimit: 200, criterion: 'loudness-over-floor' };
const session = (deviceId: string, over: Row = {}): Row => ({ id: `${deviceId}-s1`, deviceId, seq: 1, state: 'running', startedAt: T(0), policySnapshot: POLICY, closedAt: null, closeReason: null, closeRequestReason: null, closeRequestedAt: null, pauseReason: null, releaseConfirmedAt: null, ...over });

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (cond === null || cond instanceof Date || typeof cond !== 'object') return row[key] === cond;
    return 'not' in (cond as Row) ? row[key] !== (cond as Row).not : false;
  });
}

function table(rows: Row[]) {
  const hit = (where: Row) => rows.filter((r) => matches(r, where));
  return {
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where)),
    findFirst: vi.fn(async ({ where }: { where: Row }) => hit(where)[0] ?? null),
    findUnique: vi.fn(async ({ where }: { where: Row }) => hit(where)[0] ?? null),
    create: vi.fn(async ({ data }: { data: Row }) => (rows.push(data), data)),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => ({ count: hit(where).map((r) => Object.assign(r, data)).length })),
  };
}

/** Квота прибора: занято `used` из 1000 байт буфера; `boom` — прибор, чья квота не читается. */
function make(sessions: Row[], usedByDevice: Record<string, number> = {}) {
  const prisma = { recordingSession: table(sessions), recordingSessionCloseJob: table([]), device: { findMany: vi.fn(async () => sessions.map((s) => ({ id: s.deviceId, sessionPolicyEnabled: true, sessionPolicyDurationMinutes: 240, sessionPolicySelectionLimit: 200, sessionPolicyCriterion: 'loudness-over-floor', sessionEnabledAt: T(0) }))) } };
  const devices = { getQuota: vi.fn(async (deviceId: string) => {
    if (deviceId === 'boom') throw new Error('quota unreadable');
    return { buffer: { usedBytes: usedByDevice[deviceId] ?? 0, limitBytes: 1000 } };
  }) };
  return { prisma, sessions, requester: new BufferFullCloseRequester(prisma as never, devices as never), lifecycle: new RecordingSessionLifecycleService(prisma as never) };
}

afterEach(() => bindBufferThresholdStep(null));

describe('requestCloseOnBufferFull — просьба условной записью', () => {
  it('первая просьба ставит причину и время один раз; вторая время не двигает', async () => {
    const { prisma, sessions } = make([session('a')]);
    expect(await requestCloseOnBufferFull(prisma as never, 'a', T(10))).toBe(1);
    expect(await requestCloseOnBufferFull(prisma as never, 'a', T(11))).toBe(0);
    expect(sessions[0]).toMatchObject({ state: 'running', closeRequestReason: 'device_buffer_full', closeRequestedAt: T(10) });
  });

  it('чужая причина не перезаписывается; сессия в паузе и прибор без сессии — no-op', async () => {
    const { prisma, sessions } = make([session('a', { closeRequestReason: 'policy_changed', closeRequestedAt: T(5) }), session('b', { state: 'pause', pauseReason: 'live_off' })]);
    const before = JSON.stringify(sessions);
    expect([await requestCloseOnBufferFull(prisma as never, 'a', T(10)), await requestCloseOnBufferFull(prisma as never, 'b', T(10)), await requestCloseOnBufferFull(prisma as never, 'nobody', T(10))]).toEqual([0, 0, 0]);
    expect(JSON.stringify(sessions)).toBe(before);
  });
});

describe('порог буфера на тике', () => {
  it('на пороге остановки и выше — просьба; ниже порога — тишина; сбой квоты одного прибора соседей не держит', async () => {
    const { requester, sessions } = make([session('boom'), session('at'), session('above'), session('below'), session('paused', { state: 'pause' })], { at: 950, above: 1000, below: 949, paused: 1000 });
    expect(await requester.requestOnThreshold(T(30))).toBe(2);
    expect(sessions.map((s) => s.closeRequestReason)).toEqual([null, 'device_buffer_full', 'device_buffer_full', null, null]);
    expect(sessions[1]!.closeRequestedAt).toEqual(T(30));
    expect(await requester.requestOnThreshold(T(31))).toBe(0);
    expect(sessions[1]!.closeRequestedAt).toEqual(T(30));
  });

  it('шаг не привязан — тик прежний; привязан — тик просит, считает в requested и тем же тиком захватывает', async () => {
    const { requester, lifecycle, sessions } = make([session('full'), session('roomy')], { full: 990, roomy: 10 });
    expect(await requestCloseOnFullBuffers(T(30))).toBe(0);
    expect(await lifecycle.tick(T(30))).toMatchObject({ requested: 0, captured: 0 });
    requester.onModuleInit();
    expect(await lifecycle.tick(T(31))).toMatchObject({ requested: 1, captured: 1, jobsCreated: 1, errors: 0 });
    expect(sessions[0]).toMatchObject({ state: 'pause', pauseReason: 'awaiting_release', closeReason: 'device_buffer_full', closedAt: T(31) });
    expect(sessions[1]).toMatchObject({ state: 'running', closeRequestReason: null });
  });
});

describe('срок против порога в одном тике (П8)', () => {
  it('буфер на пороге и срок истёк → причина duration с границей на сроке; срок не истёк → device_buffer_full с границей «сейчас»', async () => {
    const { requester, lifecycle, sessions } = make([session('late', { startedAt: T(-300) }), session('fresh')], { late: 990, fresh: 990 });
    requester.onModuleInit();
    expect(await lifecycle.tick(T(30))).toMatchObject({ requested: 2, captured: 2, errors: 0 });
    expect(sessions[0]).toMatchObject({ closeRequestReason: 'duration', closeReason: 'duration', closeRequestedAt: T(-60), closedAt: T(-60) });
    expect(sessions[1]).toMatchObject({ closeRequestReason: 'device_buffer_full', closeReason: 'device_buffer_full', closedAt: T(30) });
  });
});

describe('releaseConfirmed — «освобождение подтверждено» (П6)', () => {
  const closedAt = T(60);
  const s = (id: string, minutes: number) => ({ id, createdAt: T(minutes) });
  const check = (bufferSamples: { id: string; createdAt: Date }[]) => releaseConfirmed({ closedAt, selectedIds: ['sel'], pinnedIds: ['pin'], bufferSamples });

  it('в буфере остались только пробы паузы — подтверждено; пустой буфер не требуется', () => {
    expect([check([s('p1', 61), s('p2', 90)]), check([])]).toEqual([true, true]);
  });

  it('старая проба вне выбранных и помеченных — нет; проба ровно на границе closedAt — нет', () => {
    expect([check([s('left', 30), s('p1', 61)]), check([s('edge', 60)])]).toEqual([false, false]);
  });

  it('выбранная или помеченная ещё лежит в буфере — нет, даже если её время позже границы', () => {
    expect([check([s('sel', 30)]), check([s('pin', 10), s('p1', 61)]), check([s('sel', 61)])]).toEqual([false, false, false]);
  });

  it('литерал ключа папки сессии', () => expect(RECORDING_SESSION_SYSTEM_KEY).toBe('recording-session'));
});
