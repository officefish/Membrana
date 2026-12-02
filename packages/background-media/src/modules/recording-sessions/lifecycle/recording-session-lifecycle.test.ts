/**
 * Зубы жизненного цикла сессии записи (#2736 m1). Prisma — подставная память с условными `updateMany` и
 * уникальными ключами `(deviceId, seq)` / `sessionId`: условие записи исполняется, а не сверяется по вызову.
 * Порчи, проверенные красным: снять `closeRequestReason: null` из условия просьбы → «причина не перезаписывается»;
 * `closeRequestedAt = now` вместо срока → «граница — срок»; снять условие лиза → «живой лиз — отказ».
 */
import 'reflect-metadata';

import { UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';

import { ApiTokenGuard } from '../../../common/guards/api-token.guard';
import { CLOSE_JOB_LEASE_MS, RecordingSessionLifecycleService } from './recording-session-lifecycle.service';
import { RecordingSessionTickController } from './recording-session-tick.controller';

type Row = Record<string, unknown>;
const NOW = new Date('2026-12-02T12:00:00.000Z');
const ago = (minutes: number, seconds = 0) => new Date(NOW.getTime() - minutes * 60_000 - seconds * 1000);
const POLICY = { enabled: true, durationMinutes: 240, selectionLimit: 200, criterion: 'loudness-over-floor' };

const device = (id: string, over: Row = {}): Row => ({ id, sessionPolicyEnabled: true, sessionPolicyDurationMinutes: 240, sessionPolicySelectionLimit: 200, sessionPolicyCriterion: 'loudness-over-floor', sessionEnabledAt: ago(10), ...over });
const session = (deviceId: string, seq: number, over: Row = {}): Row => ({ id: `${deviceId}-s${seq}`, deviceId, seq, state: 'running', startedAt: ago(10), policySnapshot: POLICY, closedAt: null, closeReason: null, closeRequestReason: null, closeRequestedAt: null, pauseReason: null, releaseConfirmedAt: null, ...over });

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (cond === null || cond instanceof Date || typeof cond !== 'object') return row[key] === cond;
    const c = cond as { not?: unknown; lt?: Date };
    return 'not' in c ? row[key] !== c.not : row[key] instanceof Date && (row[key] as Date) < c.lt!;
  });
}

function table(rows: Row[], uniqueKey: (r: Row) => string, defaults: Row = {}) {
  return {
    rows,
    findFirst: vi.fn(async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where)).sort((a, b) => (b.seq as number) - (a.seq as number))[0] ?? null),
    findUnique: vi.fn(async ({ where }: { where: Row }) => rows.find((r) => matches(r, where)) ?? null),
    create: vi.fn(async ({ data }: { data: Row }) => {
      const row = { ...defaults, id: `new-${rows.length}`, ...data };
      if (rows.some((r) => uniqueKey(r) === uniqueKey(row))) throw Object.assign(new Error('unique'), { code: 'P2002' });
      rows.push(row);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = rows.filter((r) => matches(r, where));
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    }),
  };
}

function make(devices: Row[], sessions: Row[] = [], jobs: Row[] = []) {
  const recordingSession = table(sessions, (r) => `${r.deviceId}/${r.seq}`, session('', 0, { id: undefined }));
  const recordingSessionCloseJob = table(jobs, (r) => String(r.sessionId), { leaseUntil: null, phase: 'select', status: 'pending' });
  const prisma = { device: { findMany: vi.fn(async () => devices) }, recordingSession, recordingSessionCloseJob };
  return { service: new RecordingSessionLifecycleService(prisma as never), sessions, jobs, recordingSession };
}

describe('открытие сессии', () => {
  it('первая сессия — от включения (П14), следующая — от тика; снимок политики и seq = last + 1', async () => {
    const { service, sessions } = make([device('a'), device('b')], [session('b', 3, { state: 'closed', releaseConfirmedAt: ago(1) })]);
    expect(await service.tick(NOW)).toMatchObject({ opened: 2, skipped: 0, errors: 0 });
    expect(sessions.find((s) => s.deviceId === 'a')).toMatchObject({ seq: 1, state: 'running', startedAt: ago(10), policySnapshot: POLICY });
    expect(sessions.find((s) => s.deviceId === 'b' && s.seq === 4)).toMatchObject({ state: 'running', startedAt: NOW });
  });

  it('пауза и закрытие без подтверждённого освобождения следующую не открывают; выключенная политика — тишина', async () => {
    const { service, sessions } = make(
      [device('a'), device('b'), device('c'), device('d', { sessionPolicyEnabled: false }), device('e', { sessionEnabledAt: null })],
      [session('a', 1, { state: 'pause', pauseReason: 'no_space' }), session('b', 1, { state: 'closed' }), session('c', 1, { state: 'closed_early' })],
    );
    const report = await service.tick(NOW);
    expect(report).toMatchObject({ opened: 0, skipped: 4, errors: 0 });
    expect(report.skipReasons).toEqual([{ reason: 'paused', count: 1 }, { reason: 'release_unconfirmed', count: 2 }, { reason: 'enabled_at_missing', count: 1 }]);
    expect(sessions).toHaveLength(3);
  });

  it('коллизия (deviceId, seq): раз — перечитать и открыть; дважды — пропуск с причиной, не бросок', async () => {
    const collide = () => Promise.reject(Object.assign(new Error('unique'), { code: 'P2002' }));
    const once = make([device('a')]);
    once.recordingSession.create.mockImplementationOnce(collide);
    expect(await once.service.tick(NOW)).toMatchObject({ opened: 1, skipped: 0, errors: 0 });
    expect(once.recordingSession.findFirst).toHaveBeenCalledTimes(2);
    const twice = make([device('a')]);
    twice.recordingSession.create.mockImplementation(collide);
    expect(await twice.service.tick(NOW)).toMatchObject({ opened: 0, skipped: 1, errors: 0, skipReasons: [{ reason: 'seq_collision', count: 1 }] });
  });

  it('отказ одного прибора тик не обрывает', async () => {
    const { service, recordingSession, sessions } = make([device('a'), device('b')]);
    recordingSession.findFirst.mockImplementationOnce(() => Promise.reject(new Error('db down')));
    expect(await service.tick(NOW)).toMatchObject({ opened: 1, errors: 1 });
    expect(sessions.map((s) => s.deviceId)).toEqual(['b']);
  });
});

describe('просьба и захват закрытия', () => {
  it('срок: тик опоздал на 50 с — граница остаётся сроком; захват и задание — тем же тиком', async () => {
    const deadline = ago(0, 50);
    const { service, sessions, jobs } = make([device('a')], [session('a', 1, { startedAt: ago(240, 50) })]);
    expect(await service.tick(NOW)).toMatchObject({ opened: 0, requested: 1, captured: 1, jobsCreated: 1 });
    expect(sessions[0]).toMatchObject({ state: 'pause', pauseReason: 'awaiting_release', closeRequestReason: 'duration', closeRequestedAt: deadline, closedAt: deadline, closeReason: 'duration' });
    expect(jobs).toEqual([expect.objectContaining({ sessionId: 'a-s1', phase: 'select', status: 'pending', leaseUntil: null })]);
    expect(await service.tick(NOW)).toMatchObject({ opened: 0, requested: 0, captured: 0, jobsCreated: 0, skipped: 1 });
  });

  it.each([
    ['выключение', { sessionPolicyEnabled: false }, 'policy_disabled'],
    ['смена объёма', { sessionPolicySelectionLimit: 50 }, 'policy_changed'],
    ['смена критерия', { sessionPolicyCriterion: 'drone-likeness' }, 'policy_changed'],
  ])('политика: %s → просьба с границей «сейчас»', async (_name, over, reason) => {
    const { service, sessions } = make([device('a', over)], [session('a', 1)]);
    expect(await service.tick(NOW)).toMatchObject({ requested: 1, captured: 1 });
    expect(sessions[0]).toMatchObject({ closeReason: reason, closedAt: NOW });
  });

  it('первая причина побеждает: срок и политика в одном тике — срок; прежняя просьба не перезаписывается', async () => {
    const both = make([device('a', { sessionPolicyEnabled: false })], [session('a', 1, { startedAt: ago(300) })]);
    expect(await both.service.tick(NOW)).toMatchObject({ requested: 1, captured: 1 });
    expect(both.sessions[0]).toMatchObject({ closeReason: 'duration', closedAt: ago(60) });
    const earlier = make([device('a')], [session('a', 1, { startedAt: ago(300), closeRequestReason: 'policy_changed', closeRequestedAt: ago(90) })]);
    expect(await earlier.service.tick(NOW)).toMatchObject({ requested: 0, captured: 1 });
    expect(earlier.sessions[0]).toMatchObject({ closeRequestReason: 'policy_changed', closeReason: 'policy_changed', closedAt: ago(90) });
  });

  it('захват без просьбы — no-op; повторный захват — no-op', async () => {
    const { service, sessions } = make([device('a')], [session('a', 1)]);
    expect(await service.capture(sessions[0] as never)).toBe(false);
    expect(await service.tick(NOW)).toMatchObject({ requested: 0, captured: 0, jobsCreated: 0 });
    expect(sessions[0]).toMatchObject({ state: 'running', closedAt: null });
    const requested = { id: 'a-s1', closeRequestReason: 'duration', closeRequestedAt: ago(1) };
    Object.assign(sessions[0]!, requested);
    expect([await service.capture(requested), await service.capture(requested)]).toEqual([true, false]);
  });
});

describe('сбой, просроченная первая сессия, повтор тика (ревью ведущего блока)', () => {
  it('обрыв между захватом и заданием: пауза «ждёт освобождения» без задания — тик досоздаёт одно; пауза с иной причиной задания не получает', async () => {
    const paused = { state: 'pause', pauseReason: 'awaiting_release', closeRequestReason: 'duration', closeRequestedAt: ago(5), closedAt: ago(5), closeReason: 'duration' };
    const { service, jobs } = make([device('a'), device('b')], [session('a', 1, paused), session('b', 1, { ...paused, pauseReason: 'no_space' })]);
    expect(await service.tick(NOW)).toMatchObject({ opened: 0, requested: 0, captured: 0, jobsCreated: 1, errors: 0 });
    expect(await service.tick(NOW)).toMatchObject({ jobsCreated: 0, errors: 0 });
    expect(jobs.map((j) => j.sessionId)).toEqual(['a-s1']);
  });

  it('первая сессия просрочена сразу: один тик открывает от включения, просит по сроку, захватывает и заводит задание', async () => {
    const enabledAt = ago(600);
    const deadline = ago(360);
    const { service, sessions, jobs } = make([device('a', { sessionEnabledAt: enabledAt })]);
    expect(await service.tick(NOW)).toEqual({ opened: 1, requested: 1, captured: 1, jobsCreated: 1, skipped: 0, errors: 0, skipReasons: [] });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ seq: 1, startedAt: enabledAt, state: 'pause', pauseReason: 'awaiting_release', closeRequestReason: 'duration', closeRequestedAt: deadline, closedAt: deadline, closeReason: 'duration' });
    expect(jobs.map((j) => j.sessionId)).toEqual([sessions[0]!.id]);
  });

  it('два тика подряд с тем же now: второй ничего не открывает, не просит, не захватывает и не заводит; причина и времена те же, задание одно', async () => {
    const { service, sessions, jobs } = make([device('a', { sessionPolicyEnabled: false }), device('b')], [session('a', 1, { startedAt: ago(300) })]);
    expect(await service.tick(NOW)).toMatchObject({ opened: 1, requested: 1, captured: 1, jobsCreated: 1, errors: 0 });
    expect(sessions[0]).toMatchObject({ closeReason: 'duration', closedAt: ago(60) });
    const after = JSON.stringify([sessions, jobs]);
    expect(await service.tick(NOW)).toMatchObject({ opened: 0, requested: 0, captured: 0, jobsCreated: 0, errors: 0 });
    expect(JSON.stringify([sessions, jobs])).toBe(after);
    expect(jobs).toHaveLength(1);
  });
});

describe('claimCloseJob: лиз 10 минут условной записью', () => {
  it('свободное задание — выдан; живой лиз — отказ; после истечения — выдан снова; чужой sessionId — отказ', async () => {
    const { service, jobs } = make([], [], [{ sessionId: 's1', leaseUntil: null }]);
    expect(await service.claimCloseJob('s1', NOW)).toBe(true);
    expect(jobs[0]!.leaseUntil).toEqual(new Date(NOW.getTime() + CLOSE_JOB_LEASE_MS));
    expect(await service.claimCloseJob('s1', new Date(NOW.getTime() + CLOSE_JOB_LEASE_MS))).toBe(false);
    expect(await service.claimCloseJob('s1', new Date(NOW.getTime() + CLOSE_JOB_LEASE_MS + 1))).toBe(true);
    expect(await service.claimCloseJob('s2', NOW)).toBe(false);
  });
});

describe('дверь тика', () => {
  it('POST v1/internal/recording-sessions/tick под ApiTokenGuard; без токена — 401; время — серверное, тела нет', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, RecordingSessionTickController)).toBe('v1/internal/recording-sessions');
    expect(Reflect.getMetadata(GUARDS_METADATA, RecordingSessionTickController)).toEqual([ApiTokenGuard]);
    const handler = RecordingSessionTickController.prototype.tick;
    expect([Reflect.getMetadata(PATH_METADATA, handler), Reflect.getMetadata(METHOD_METADATA, handler), handler.length]).toEqual(['tick', 1, 0]);
    const guard = new ApiTokenGuard({ API_INTERNAL_TOKEN: 'door-test-value' } as never);
    const request = (headers: Row) => ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as never;
    expect(() => guard.canActivate(request({}))).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(request({ 'x-membrana-token': 'wrong' }))).toThrow(UnauthorizedException);
    expect(new UnauthorizedException().getStatus()).toBe(401);
    const lifecycle = { tick: vi.fn(async () => ({ opened: 0 })) };
    const before = Date.now();
    await new RecordingSessionTickController(lifecycle as never).tick();
    expect((lifecycle.tick.mock.calls[0] as unknown as [Date])[0].getTime()).toBeGreaterThanOrEqual(before);
  });
});
