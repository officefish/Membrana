/**
 * Зубы дверей сессии записи (#2736 m3). Prisma — подставная память: условие `updateMany` исполняется, а не сверяется
 * по вызову; `writes` считает каждую попытку записи. Порчи, проверенные красным, — в описании PR.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import { MediaDeviceAccessGuard } from '../../../common/guards/media-device-access.guard';
import { DevicesModule } from '../../devices/devices.module';
import { DevicesService } from '../../devices/devices.service';
import { CLOSE_REASON_DEVICE_BUFFER_FULL } from '../close/buffer-full-close';
import { SELECTION_MODES } from '../close/session-close-plan';
import { RecordingSessionDoorsController } from './recording-session-doors.controller';
import { RecordingSessionDoorsService, retryKind } from './recording-session-doors.service';
import { SessionCleanupSource } from './session-cleanup.source';
import { CLOSE_REASON_WORDS, NEUTRAL_WORDS, NO_SESSION_WORDS, PAUSE_REASONS, RESOLVE_WORDS, SESSION_STATES, describeSession, dropDoneWords, dropWarningWords } from './session-words';
type Row = Record<string, unknown>;
const NOW = new Date('2026-12-02T12:00:00.000Z');
const HOUR_AHEAD = new Date(NOW.getTime() + 3_600_000);
const S1 = '11111111-1111-4111-8111-111111111111';
const OUTCOMES = { selected: 1, pinned: 1, remainder: 1, selectionMode: 'measured', measureSkipped: 0, roundsUnordered: 0, refusal: { reason: 'decode-failed', detail: 'sample-d at blob/secret/d.wav' } };
const session = (over: Row = {}): Row => ({ id: S1, deviceId: 'dev-1', seq: 3, state: 'pause', pauseReason: 'close_failed', closeReason: 'duration', selectionMode: 'measured', startedAt: new Date('2026-12-02T06:00:00Z'), closedAt: new Date('2026-12-02T10:00:00Z'), cleanupSeq: null, releaseConfirmedAt: null, folderCollectionId: 'folder-x', policySnapshot: { criterion: 'c' }, ...over });
const job = (over: Row = {}): Row => ({ id: 'job-db-id', sessionId: S1, phase: 'select', status: 'dead_letter', attempt: 5, nextAttemptAt: null, leaseUntil: HOUR_AHEAD, lastError: 'boom', selectedIds: ['sample-a'], pinnedIds: ['sample-b'], storageRefs: [{ id: 'sample-c', storageRef: 'blob/secret/c.wav' }], outcomes: OUTCOMES, ...over });
const smp = (id: string, kind = 'buffer'): Row => ({ id, deviceId: 'dev-1', storageRef: `blob/${id}`, kind });
const hit = (row: Row, where: Row) => Object.entries(where).every(([k, c]) => {
  if (c === null || typeof c !== 'object' || c instanceof Date) return row[k] === c;
  const o = c as { not?: unknown; gt?: Date };
  return 'gt' in o ? row[k] instanceof Date && (row[k] as Date) > o.gt! : row[k] !== o.not;
});

function make(sessions: Row[] = [], jobs: Row[] = [], sessionPolicyEnabled = false, live = false, samples: Row[] = []) {
  let writes = 0;
  const table = (rows: Row[]) => ({
    findUnique: async ({ where }: { where: Row }) => {
      const row = rows.find((r) => hit(r, where));
      return row ? { ...row } : null;
    },
    findFirst: async ({ where, orderBy }: { where: Row; orderBy?: Row }) => {
      const [key, dir] = Object.entries(orderBy ?? { seq: 'desc' })[0] as [string, string];
      const row = rows.filter((r) => hit(r, where)).sort((a, b) => ((b[key] as number) - (a[key] as number)) * (dir === 'desc' ? 1 : -1))[0];
      const closeJob = jobs.find((j) => j.sessionId === row?.id);
      return row ? { ...row, closeJob: closeJob ? { ...closeJob } : null } : null; // чтение — снимок, а не ссылка на строку
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      writes += 1;
      const hits = rows.filter((r) => hit(r, where));
      hits.forEach((r) => Object.assign(r, data));
      return { count: hits.length };
    },
  });
  const sample = { findMany: async ({ where }: { where: { deviceId?: string; id?: { in?: string[] } } }) => samples.filter((r) => r.deviceId === where.deviceId && (where.id?.in ?? []).includes(r.id as string)).map((r) => ({ id: r.id, storageRef: r.storageRef, collection: { kind: r.kind } })) };
  // Транзакция с откатом: бросок внутри возвращает строки к снимку начала (зубы без гонок — снимок не затирает чужое).
  const $transaction = async (fn: (tx: unknown) => unknown) => {
    const keep = [sessions, jobs].map((rows) => rows.map((r) => ({ ...r })));
    try {
      return await fn(prisma);
    } catch (error) {
      [sessions, jobs].forEach((rows, i) => rows.forEach((r, j) => Object.assign(r, keep[i][j])));
      throw error;
    }
  };
  const prisma = { recordingSession: table(sessions), recordingSessionCloseJob: table(jobs), device: { findUnique: async () => ({ id: 'dev-1', sessionPolicyEnabled, bufferPolicy: 'stop', bufferPolicyParams: null }) }, sample, deviceWorkspace: { count: async () => 0 }, $transaction };
  const doors = new RecordingSessionDoorsService(prisma as never, { SESSION_PURGE_LIVE_ENABLED: live });
  return { doors, prisma, sessions, jobs, writes: () => writes, retry: (deviceId = 'dev-1', id = S1) => doors.resolve(deviceId, id, 'retry', NOW) };
}

describe('словарь человека', () => {
  const plain = (text: string) => expect(text).toMatch(/^[А-ЯЁ][^A-Za-z_{}]+\.$/);
  it('у каждого состояния, причины паузы, причины закрытия и режима выборки есть фраза без кодов', () => {
    const src = ['lifecycle/recording-session-lifecycle.service.ts', 'close/recording-session-close.runner.ts'].map((f) => readFileSync(`${__dirname}/../${f}`, 'utf8')).join('\n');
    // Словари машины без списка читаются из её исходника: новая пауза или причина просьбы без фразы — красный.
    const pauseCodes = [...src.matchAll(/export const PAUSE_\w+ = '(\w+)'/g)].map((m) => m[1]);
    const closeCodes = [.../CloseRequestReason = ([^;]+);/.exec(src)![1].matchAll(/'(\w+)'/g)].map((m) => m[1]).concat(CLOSE_REASON_DEVICE_BUFFER_FULL);
    expect([pauseCodes.length, closeCodes.length, SESSION_STATES.length, SELECTION_MODES.length]).toEqual([4, 4, 4, 2]);
    expect(Object.keys(CLOSE_REASON_WORDS).sort()).toEqual([...closeCodes].sort());
    const cases = [...SESSION_STATES.map((state) => ({ state, pauseReason: 'live_off', closeReason: 'duration' })), ...[...PAUSE_REASONS, ...pauseCodes].map((pauseReason) => ({ state: 'pause', pauseReason })), ...closeCodes.map((closeReason) => ({ state: 'closed_early', closeReason })), ...SELECTION_MODES.map((selectionMode) => ({ state: 'running', selectionMode }))];
    for (const codes of cases) {
      const { message, unknown } = describeSession(codes);
      expect([codes, unknown]).toEqual([codes, []]);
      plain(message);
    }
    expect(describeSession({ state: 'closed_early', closeReason: 'device_buffer_full' }).message).toContain('раньше срока: буфер прибора заполнился. Записи не потеряны');
    Object.values({ ...NO_SESSION_WORDS, ...RESOLVE_WORDS }).forEach(plain);
  });
  it('фраза не обещает невыполнимого: «Повторить» — только там, где повтор возможен; у closed_early по одной точке на предложение', () => {
    const waiting = { phase: 'select', status: 'retry', attempt: 1, nextAttemptAt: HOUR_AHEAD, outcomes: null };
    for (const codes of [...SESSION_STATES.map((state) => ({ state, pauseReason: null as string | null })), ...PAUSE_REASONS.map((pauseReason) => ({ state: 'pause' as const, pauseReason }))]) {
      const retryable = [null, waiting].some((j) => retryKind(codes, j, NOW) !== null);
      expect([codes, describeSession({ ...codes, closeReason: 'duration' }).message.includes('Повторить') && !retryable]).toEqual([codes, false]);
    }
    expect(RESOLVE_WORDS.invalid_action).toBe('Неизвестное действие.');
    for (const closeReason of [...Object.keys(CLOSE_REASON_WORDS), 'brand_new', null]) {
      expect(describeSession({ state: 'closed_early', closeReason }).message).toMatch(/^Сессия завершена раньше срока(: [а-яё ]+)?. Записи не потеряны: [^.{}]+.$/);
    }
  });
  it('неизвестный код дверь не роняет: нейтральная фраза и отчёт', async () => {
    expect(describeSession({ state: 'idle' })).toEqual({ message: NEUTRAL_WORDS, unknown: ['state:idle'] });
    expect(describeSession({ state: 'pause', pauseReason: 'brand_new' })).toEqual({ message: 'Сессия приостановлена.', unknown: ['pauseReason:brand_new'] });
    expect(describeSession({ state: 'closed_early', closeReason: null, selectionMode: 'x' }).unknown).toEqual(['closeReason:', 'selectionMode:x']);
    await expect(make([session({ state: 'toString', pauseReason: null })]).doors.current('dev-1', NOW)).resolves.toMatchObject({ state: 'toString', message: `${NEUTRAL_WORDS} Записи отобраны по выбранному признаку.` });
  });
});

describe('GET current', () => {
  it('отдаёт коды и фразу; адресов, идентификаторов проб, номера задания, cleanupSeq и лиза в ответе нет', async () => {
    const view = await make([session({ seq: 1, id: 'older' }), session({ cleanupSeq: 7, releaseConfirmedAt: NOW })], [job()]).doors.current('dev-1', NOW);
    expect(view).toEqual({ sessionId: S1, seq: 3, state: 'pause', pauseReason: 'close_failed', closeReason: 'duration', selectionMode: 'measured', startedAt: '2026-12-02T06:00:00.000Z', closedAt: '2026-12-02T10:00:00.000Z', message: 'Завершить сессию не удалось после нескольких попыток. Нажмите «Повторить». Записи отобраны по выбранному признаку.', canRetry: true, canDropUnplaced: false, job: { phase: 'select', status: 'dead_letter', attempt: 5, nextAttemptAt: null, outcomes: { ...OUTCOMES, refusal: { reason: 'decode-failed' }, ring: null } } });
    expect(JSON.stringify(view)).not.toMatch(/sample-|blob\/|job-db-id|cleanupSeq|lease|storageRef|Ids|boom|folder|policySnapshot|releaseConfirmed/i);
  });
  it('сессий нет: «выключены» и «включены, но не открыта» — две разные формы', async () => {
    const none = { sessionId: null, canRetry: false, canDropUnplaced: false };
    expect(await make([], [], false).doors.current('dev-1', NOW)).toEqual({ ...none, sessionsEnabled: false, message: 'Сессии записи выключены.' });
    expect(await make([], [], true).doors.current('dev-1', NOW)).toEqual({ ...none, sessionsEnabled: true, message: 'Сессии включены, первая ещё не открыта.' });
  });
});

describe('POST resolve', () => {
  it('retry на close_failed сбрасывает задание и возвращает сессию в awaiting_release; второй такой же — wrong_state, не второй сброс', async () => {
    const m = make([session()], [job()]);
    const both = await Promise.all([m.retry(), m.retry()]); // оба прочитали close_failed; ворота пропускают одного
    expect(both.map((r) => r.ok)).toEqual([true, false]);
    expect(both[1]).toEqual({ ok: false, reason: 'wrong_state', message: RESOLVE_WORDS.wrong_state });
    expect(m.jobs[0]).toEqual(job({ attempt: 0, nextAttemptAt: null, status: 'pending', lastError: null }));
    expect(m.sessions[0]).toEqual(session({ pauseReason: 'awaiting_release' }));
    m.jobs[0].attempt = 2; // исполнитель успел поработать: поздний повтор его счёт не трогает
    expect([await m.retry(), m.jobs[0].attempt, m.writes()]).toEqual([both[1], 2, 3]);
  });
  it.each([{ state: 'running', pauseReason: null }, { state: 'closed', pauseReason: null }, { state: 'pause', pauseReason: 'live_off' }, { state: 'pause', pauseReason: 'no_space' }, { state: 'pause', pauseReason: 'awaiting_release' }])('retry на %o — wrong_state без записи', async (over) => {
    const m = make([session(over)], [job({ status: 'retry', attempt: 1, nextAttemptAt: new Date(NOW.getTime() - 1) })]);
    expect([await m.retry(), m.writes()]).toEqual([{ ok: false, reason: 'wrong_state', message: RESOLVE_WORDS.wrong_state }, 0]);
  });
  it('retry при ожидании повтора снимает только nextAttemptAt', async () => {
    const waiting = { status: 'retry', attempt: 1, nextAttemptAt: HOUR_AHEAD };
    const m = make([session({ pauseReason: 'awaiting_release' })], [job(waiting)]);
    expect(await m.doors.current('dev-1', NOW)).toMatchObject({ canRetry: true, job: { nextAttemptAt: HOUR_AHEAD.toISOString() } });
    expect(await m.retry()).toEqual({ ok: true, effect: 'backoff_cleared', message: RESOLVE_WORDS.backoff_cleared });
    expect([m.jobs[0], m.sessions[0], m.writes()]).toEqual([job({ ...waiting, nextAttemptAt: null }), session({ pauseReason: 'awaiting_release' }), 1]);
  });
  it('застрявшая пара «ждёт освобождения + dead_letter»: canRetry и фраза «Повторить»; retry сбрасывает задание, второй такой же — wrong_state', async () => {
    const m = make([session({ pauseReason: 'awaiting_release' })], [job()]);
    expect(await m.doors.current('dev-1', NOW)).toMatchObject({ pauseReason: 'awaiting_release', canRetry: true, message: 'Завершить сессию не удалось после нескольких попыток. Нажмите «Повторить». Записи отобраны по выбранному признаку.' });
    const both = await Promise.all([m.retry(), m.retry()]); // оба прочитали dead_letter; ворота задания пропускают одного
    expect(both).toEqual([{ ok: true, effect: 'restarted', message: RESOLVE_WORDS.restarted }, { ok: false, reason: 'wrong_state', message: RESOLVE_WORDS.wrong_state }]);
    expect([m.jobs[0], m.sessions[0], m.writes()]).toEqual([job({ attempt: 0, nextAttemptAt: null, status: 'pending', lastError: null }), session({ pauseReason: 'awaiting_release' }), 2]);
    expect(await m.doors.current('dev-1', NOW)).toMatchObject({ canRetry: false, message: expect.stringContaining('Ничего делать не нужно.') });
  });
  it('drop_unplaced при выключенном ключе — всегда action_not_applicable, ни одной записи, карточка без предупреждения', async () => {
    for (const pauseReason of PAUSE_REASONS) {
      const m = make([session({ pauseReason })], [job({ phase: 'move', leaseUntil: null })], false, false, [smp('sample-a')]);
      expect(await m.doors.resolve('dev-1', S1, 'drop_unplaced', NOW)).toEqual({ ok: false, reason: 'action_not_applicable', message: 'Сейчас удалять нечего: пробный режим ничего не переносит и не удаляет.' });
      const card = await m.doors.current('dev-1', NOW);
      expect([m.writes(), m.jobs[0], m.sessions[0], card.canDropUnplaced, 'dropUnplaced' in card]).toEqual([0, job({ phase: 'move', leaseUntil: null }), session({ pauseReason }), false, false]);
    }
  });
  it('чужая сессия — unknown_session; незнакомое действие и пустое тело — invalid_action; запись не идёт', async () => {
    const m = make([session()], [job()]);
    const controller = new RecordingSessionDoorsController(m.doors);
    for (const [deviceId, id] of [['dev-2', S1], ['dev-1', S1.replace('1', '2')], ['dev-1', 'not-a-uuid']]) expect(await controller.resolve(deviceId, id, { action: 'retry' })).toMatchObject({ ok: false, reason: 'unknown_session' });
    for (const body of [undefined, null, {}, { action: 'purge' }, 'retry']) expect(await controller.resolve('dev-1', S1, body)).toEqual({ ok: false, reason: 'invalid_action', message: RESOLVE_WORDS.invalid_action });
    expect(m.writes()).toBe(0);
    expect(await controller.resolve('dev-1', S1, { action: 'retry' })).toMatchObject({ ok: true, effect: 'restarted' });
  });
  it('двери под охраной прибора: без удостоверения — 401; отказ resolve — 200', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, RecordingSessionDoorsController)).toBe('v1/devices/:deviceId/recording-sessions');
    expect(Reflect.getMetadata(GUARDS_METADATA, RecordingSessionDoorsController)).toEqual([MediaDeviceAccessGuard]);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, RecordingSessionDoorsController.prototype.resolve)).toBe(200);
    const guard = new MediaDeviceAccessGuard({ API_INTERNAL_TOKEN: 'door-test-value' } as never, {} as never, { verify: async () => ({ verdict: 'unknown' }) } as never);
    const request = (headers: Row) => ({ switchToHttp: () => ({ getRequest: () => ({ headers, params: { deviceId: 'dev-1' } }) }) }) as never;
    await expect(guard.canActivate(request({}))).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(guard.canActivate(request({ 'x-membrana-token': 'wrong' }))).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('drop_unplaced под боевым ключом (v4)', () => {
  const PAST = new Date(NOW.getTime() - 1);
  const WORDS = { del: (n: number) => `Не поместившиеся записи (до ${n}) будут удалены при ближайшей проверке, после этого сессия завершится сама.`, warn: (n: number) => `Не поместившиеся записи (до ${n}) будут удалены безвозвратно.`, pin: (m: number) => `Помеченные записи (${m}) останутся в буфере — перенесите их в библиотеку сами, когда освободите место.` };
  const noSpace = (over: Row = {}) => session({ pauseReason: 'no_space', ...over });
  // Буфер — журнал: перенесённые лежат в папке, невлезшие — в буфере.
  const pool = (buffer: string[], moved: string[] = []) => [...buffer.map((id) => smp(id)), ...moved.map((id) => smp(id, 'session_folder'))];
  const drop = (m: ReturnType<typeof make>) => m.doors.resolve('dev-1', S1, 'drop_unplaced', NOW);
  const moveJob = job({ phase: 'move', status: 'pending', attempt: 0, leaseUntil: null, lastError: null, selectedIds: ['s-moved', 's-left1', 's-left2'], pinnedIds: ['p-moved', 'p-left'], storageRefs: [{ id: 'r-1', storageRef: 'blob/r-1' }, { id: 's-left1', storageRef: 'blob/s-left1' }] });

  it('из фазы move: невлезшие выбранные → в снимок остатка без дублей, перенесённые остаются, невлезшие помеченные сняты; delete, awaiting_release; повтор — отказ без записи', async () => {
    const m = make([noSpace()], [{ ...moveJob }], false, true, pool(['s-left1', 's-left2', 'p-left'], ['s-moved', 'p-moved']));
    const card = await m.doors.current('dev-1', NOW);
    expect(card).toMatchObject({ canDropUnplaced: true, dropUnplaced: { deleteUpTo: 2, pinnedLeft: 1, warning: `${WORDS.warn(2)} ${WORDS.pin(1)}` } });
    expect(JSON.stringify(card)).not.toMatch(/s-left|s-moved|p-left|blob\/|job-db-id|Ids|storageRef/);
    expect(await drop(m)).toEqual({ ok: true, effect: 'unplaced_dropped', message: `${WORDS.del(2)} ${WORDS.pin(1)}` });
    const refs = [{ id: 'r-1', storageRef: 'blob/r-1' }, { id: 's-left1', storageRef: 'blob/s-left1' }, { id: 's-left2', storageRef: 'blob/s-left2' }];
    const dropped = job({ ...moveJob, phase: 'delete', selectedIds: ['s-moved'], pinnedIds: ['p-moved'], storageRefs: refs, outcomes: { ...OUTCOMES, drop_unplaced: { dropped: 2, pinnedLeft: 1 } } });
    expect([m.jobs[0], m.sessions[0], m.writes()]).toEqual([dropped, noSpace({ pauseReason: 'awaiting_release' }), 2]);
    expect(await drop(m)).toEqual({ ok: false, reason: 'wrong_state', message: 'Эти записи уже удалены или сессия уже не на паузе. Ничего не удалено повторно.' });
    expect([m.jobs[0], m.writes(), 'dropUnplaced' in (await m.doors.current('dev-1', NOW))]).toEqual([dropped, 2, false]);
  });
  it('из фазы ring (ничего не перенесено, лиз истёк, ожидание повтора): все выбранные — в снимок, помеченные сняты, счёт попыток сброшен', async () => {
    const m = make([noSpace()], [job({ phase: 'ring', status: 'retry', attempt: 3, nextAttemptAt: HOUR_AHEAD, leaseUntil: PAST, selectedIds: ['sample-a'], storageRefs: [] })], false, true, pool(['sample-a', 'sample-b']));
    expect(await drop(m)).toEqual({ ok: true, effect: 'unplaced_dropped', message: `${WORDS.del(1)} ${WORDS.pin(1)}` });
    expect(m.jobs[0]).toEqual(job({ phase: 'delete', status: 'pending', attempt: 0, nextAttemptAt: null, lastError: null, leaseUntil: PAST, selectedIds: [], pinnedIds: [], storageRefs: [{ id: 'sample-a', storageRef: 'blob/sample-a' }], outcomes: { ...OUTCOMES, drop_unplaced: { dropped: 1, pinnedLeft: 1 } } }));
    expect(m.sessions[0]).toMatchObject({ pauseReason: 'awaiting_release' });
  });
  it.each([
    ['не та пауза', { pauseReason: 'awaiting_release' }, {}, 'Сейчас удалять нечего: сессия не на паузе «нет места».'],
    ['пробный режим', { pauseReason: 'live_off' }, {}, 'Сейчас удалять нечего: сессия не на паузе «нет места».'],
    ['сессия идёт', { state: 'running', pauseReason: null }, {}, 'Сейчас удалять нечего: сессия не на паузе «нет места».'],
    ['лиз занят', {}, { leaseUntil: HOUR_AHEAD }, 'Сейчас сессию проверяет система. Повторите через минуту — ничего не удалено.'],
    ['фаза не ring/move', {}, { phase: 'delete', leaseUntil: null }, 'Эти записи уже удалены или сессия уже не на паузе. Ничего не удалено повторно.'],
  ])('%s — wrong_state своей фразой, ноль записей', async (_, over, jobOver, message) => {
    const m = make([noSpace(over)], [{ ...moveJob, ...jobOver }], false, true, pool(['s-left1']));
    expect([await drop(m), m.writes(), m.jobs[0]]).toEqual([{ ok: false, reason: 'wrong_state', message }, 0, { ...moveJob, ...jobOver }]);
  });
  it('чужая сессия — unknown_session, ноль записей; сессия ушла с паузы посреди транзакции — откат записи задания', async () => {
    const m = make([noSpace()], [{ ...moveJob }], false, true, pool(['s-left1']));
    expect([await m.doors.resolve('dev-2', S1, 'drop_unplaced', NOW), m.writes()]).toEqual([{ ok: false, reason: 'unknown_session', message: RESOLVE_WORDS.unknown_session }, 0]);
    const read = m.prisma.recordingSessionCloseJob.findUnique;
    m.prisma.recordingSessionCloseJob.findUnique = async (q) => ((m.sessions[0].pauseReason = 'awaiting_release'), read(q)); // исполнитель успел снять паузу
    expect(await drop(m)).toMatchObject({ ok: false, reason: 'wrong_state' });
    expect([m.jobs[0], m.writes()]).toEqual([moveJob, 2]);
    const late = make([noSpace()], [{ ...moveJob }], false, true, pool(['s-left1']));
    const readJob = late.prisma.recordingSessionCloseJob.findUnique;
    late.prisma.recordingSessionCloseJob.findUnique = async (q) => readJob(q).then((row) => ((late.jobs[0].leaseUntil = HOUR_AHEAD), row)); // исполнитель взял лиз после чтения
    expect([await drop(late), late.sessions[0], late.writes()]).toEqual([{ ok: false, reason: 'wrong_state', message: RESOLVE_WORDS.drop_repeated }, noSpace(), 1]);
  });
  it('слова по числам: N=0 — только помеченные; M=0 — только удаление; оба ноль — «удалять нечего»', async () => {
    const expected = [[WORDS.pin(1), WORDS.pin(1)], [WORDS.warn(2), WORDS.del(2)], [RESOLVE_WORDS.drop_nothing, RESOLVE_WORDS.drop_nothing]];
    for (const [i, buffer] of [['p-left'], ['s-left1', 's-left2'], []].entries()) {
      const m = make([noSpace()], [{ ...moveJob, pinnedIds: i === 1 ? [] : moveJob.pinnedIds }], false, true, pool(buffer, ['s-moved', 'p-moved', 's-left1', 's-left2', 'p-left'].filter((id) => !buffer.includes(id))));
      expect([(await m.doors.current('dev-1', NOW)).dropUnplaced?.warning, (await drop(m)).message]).toEqual(expected[i]);
    }
    for (const [n, k] of [[0, 1], [3, 0], [0, 0], [2, 5]]) [dropWarningWords(n, k), dropDoneWords(n, k)].forEach((text) => expect(text).toMatch(/^[А-ЯЁ][^A-Za-z_{}]+\.$/));
  });
});

describe('/quota: источник sessionCleanup', () => {
  const CONFIG = { MEDIA_USER_STORAGE_QUOTA_BYTES_PER_DEVICE: 1_000, MEDIA_BUFFER_QUOTA_BYTES_PER_DEVICE: 2_000, MEDIA_DEFAULT_DATASET_CATALOG_ID: 'catalog-free', MEDIA_DEFAULT_MAX_USER_WORKSPACES: 3 } as never;
  const quota = (sessions: Row[], wired = true) => {
    const { prisma } = make(sessions);
    return new DevicesService(prisma as never, CONFIG, {} as never, wired ? new SessionCleanupSource(prisma as never) : undefined).getQuota('dev-1');
  };
  it('подтверждённой сессии нет — null; есть — тройка сессии с наибольшим cleanupSeq; остальные поля те же', async () => {
    const bare = await quota([session()], false);
    expect(await quota([session()])).toEqual(bare);
    expect(bare.sessionCleanup).toBeNull();
    const confirmed = [session({ id: 'a', cleanupSeq: 2, releaseConfirmedAt: new Date(0) }), session({ id: 'b', cleanupSeq: 5, releaseConfirmedAt: NOW }), session({ id: 'c' }), session({ id: 'foreign', deviceId: 'dev-2', cleanupSeq: 9, releaseConfirmedAt: NOW })];
    expect(await quota(confirmed)).toEqual({ ...bare, sessionCleanup: { seq: 5, sessionId: 'b', confirmedAt: NOW.toISOString() } });
    expect(Reflect.getMetadata('providers', DevicesModule)).toContain(SessionCleanupSource);
  });
  it('номер очистки без отметки подтверждения — порча строки: признак null, /quota не падает', async () => {
    expect((await quota([session({ cleanupSeq: 4, releaseConfirmedAt: null })])).sessionCleanup).toBeNull();
    expect((await quota([session({ id: 'ok', cleanupSeq: 2, releaseConfirmedAt: NOW }), session({ cleanupSeq: 4, releaseConfirmedAt: null })])).sessionCleanup).toBeNull(); // старший номер решает, младший его не подменяет
  });
});
