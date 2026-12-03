/**
 * Зубы читателя `sessionCleanup` (recording-sessions c1, M3 П7): `sessionCleanupSignal.ts`,
 * второй потребитель сырого `/quota` в мосте политики и проводка поверх ЖИВОГО бэкенда.
 * Порчи → красный: снятие на первом чтении, тем же номером после рестарта, при чужой причине;
 * затирание номера меньшим; второй запрос `/quota` за цикл; читатель политики без тела.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerStorageBackend } from '@membrana/media-library-service';
import { BUFFER_OVERFLOW_REASONS } from '@membrana/plugin-contracts';

import {
  bindBufferPolicySourceToBackend,
  getEffectiveBufferPolicy,
  getEffectiveOverflowPolicy,
  refreshEffectiveOverflowPolicy,
  resetBufferPolicyBridgeForTests,
  subscribeQuotaRawBody,
} from '@/lib/buffer-policy-bridge';
import { useNodeConnectionStore } from '@/stores/nodeConnectionStore';

import { resetDeviceOverflowHoldForTests } from './deviceOverflowHold';
import { applyLocalGuardFromQuota } from './localGuard';
import {
  SESSION_CLEANUP_SEQ_STORE_KEY,
  createLocalStorageSessionCleanupSeqStore,
  createMemorySessionCleanupSeqStore,
  createSessionCleanupReader,
  decideSessionCleanup,
  parseSessionCleanupSignal,
  type SessionCleanupDecisionInput,
  type SessionCleanupSeqStore,
} from './sessionCleanupSignal';
import type { DeviceOverflowHold } from './types';
import { installDeviceOverflowHoldWiring, resetDeviceOverflowHoldWiringForTests } from './wiring';

const FULL = BUFFER_OVERFLOW_REASONS.DEVICE_BUFFER_FULL;
const OTHER = BUFFER_OVERFLOW_REASONS.USER_STORAGE_FULL;
const FULL_AXIS = { usedBytes: 1000, limitBytes: 1000 };
const OWNER = 'm1:d1';
const signal = (seq: number) => ({ seq, sessionId: 's-1', confirmedAt: '2026-12-03T10:00:00.000Z' });

/** Корень `/quota`; по умолчанию буфер ПУСТ — место есть, а признака может не быть. */
function quotaRoot(sessionCleanup: unknown, buffer = { usedBytes: 0, limitBytes: 1000 }): Record<string, unknown> {
  return {
    userStorage: { usedBytes: 0, limitBytes: 1000, backend: 'server' },
    buffer: { ...buffer, backend: 'server' },
    bufferPolicy: { mode: 'stop', params: null },
    sessionCleanup,
  };
}

describe('разбор и таблица решения', () => {
  it('порча формы = null, без броска', () => {
    const bad = [undefined, null, 7, 'x', [], { seq: '3' }, { ...signal(1), seq: 1.5 }, { ...signal(1), seq: -1 },
      { ...signal(1), seq: Number.NaN }, { ...signal(1), sessionId: '' }, { seq: 1, sessionId: 's' }, { ...signal(1), confirmedAt: 5 }];
    for (const shape of bad) {
      expect(parseSessionCleanupSignal(quotaRoot(shape)), JSON.stringify(shape)).toBeNull();
    }
    for (const root of [null, undefined, 'body', 42, {}]) expect(parseSessionCleanupSignal(root)).toBeNull();
    expect(parseSessionCleanupSignal(quotaRoot(signal(3)))).toEqual(signal(3));
  });

  it.each([
    ['признака нет', null, 5, FULL, 'ignore'],
    ['первое чтение — только запомнить', 3, null, FULL, 'remember'],
    ['номер вырос, удержание по полному буферу', 6, 5, FULL, 'release'],
    ['номер вырос, удержания нет', 6, 5, null, 'remember'],
    ['номер вырос, удержание с другой причиной', 6, 5, OTHER, 'remember'],
    ['тот же номер', 5, 5, FULL, 'ignore'],
    ['номер меньше сохранённого', 4, 5, FULL, 'anomaly'],
  ] as const)('%s', (_name, seq, lastSeenSeq, holdReason, expected) => {
    expect(decideSessionCleanup({ signal: seq === null ? null : signal(seq), lastSeenSeq, holdReason })).toBe(expected);
  });

  it('вход решения не содержит байт: ключи — только признак, номер и причина', () => {
    const input: Record<keyof SessionCleanupDecisionInput, true> = { signal: true, lastSeenSeq: true, holdReason: true };
    expect(Object.keys(input).sort()).toEqual(['holdReason', 'lastSeenSeq', 'signal']);
  });
});

describe('читатель: память номера и снятие', () => {
  let hold: DeviceOverflowHold;
  let store: SessionCleanupSeqStore;
  let warn: ReturnType<typeof vi.fn<(message: string) => void>>;
  const reader = () => createSessionCleanupReader({ hold, store, owner: () => OWNER, warn });

  beforeEach(() => {
    hold = resetDeviceOverflowHoldForTests();
    store = createMemorySessionCleanupSeqStore();
    warn = vi.fn<(message: string) => void>();
    applyLocalGuardFromQuota(hold, FULL_AXIS, 'stop');
  });

  it('первое чтение запоминает и НЕ снимает; рост номера снимает ровно release("cleanup")', () => {
    const release = vi.spyOn(hold, 'release');
    const read = reader();
    expect(read(quotaRoot(signal(3)))).toBe('remember');
    expect(hold.isHeld()).toBe(true);
    expect(read(quotaRoot(signal(4), FULL_AXIS))).toBe('release');
    expect(release.mock.calls).toEqual([['cleanup']]);
    expect(hold.isHeld()).toBe(false);
    expect(store.load(OWNER)).toBe(4);
  });

  it('место есть, признака нет → удержание стоит и номер не тронут', () => {
    store.save(OWNER, 2);
    expect(reader()(quotaRoot(null))).toBe('ignore');
    expect(reader()({ ...quotaRoot(null), sessionCleanup: undefined })).toBe('ignore');
    expect(hold.isHeld()).toBe(true);
    expect(store.load(OWNER)).toBe(2);
  });

  it('рестарт: новый читатель на том же хранилище с тем же номером не снимает второй раз', () => {
    store.save(OWNER, 3);
    reader()(quotaRoot(signal(4)));
    applyLocalGuardFromQuota(hold, FULL_AXIS, 'stop');
    expect(reader()(quotaRoot(signal(4)))).toBe('ignore');
    expect(hold.isHeld()).toBe(true);
  });

  it('аномалия: не снимает, сохранённое не переписывает, одно слово на номер', () => {
    store.save(OWNER, 9);
    const read = reader();
    expect([read(quotaRoot(signal(4))), read(quotaRoot(signal(4)))]).toEqual(['anomaly', 'anomaly']);
    expect(hold.isHeld()).toBe(true);
    expect(store.load(OWNER)).toBe(9);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('аномалия у другого владельца — другое событие: предупреждение звучит снова', () => {
    let owner = 'mA:dA';
    store.save('mA:dA', 9);
    const read = createSessionCleanupReader({ hold, store, owner: () => owner, warn });
    read(quotaRoot(signal(4)));
    read(quotaRoot(signal(4)));
    expect(warn).toHaveBeenCalledTimes(1);
    owner = 'mB:dB';
    store.save('mB:dB', 9);
    read(quotaRoot(signal(4)));
    read(quotaRoot(signal(4)));
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('хранилище бросает на чтении и записи → номер держит память процесса: снятие ровно одно', () => {
    const broken = (): never => {
      throw new Error('SecurityError: storage is disabled');
    };
    vi.stubGlobal('localStorage', { getItem: broken, setItem: broken });
    store = createLocalStorageSessionCleanupSeqStore();
    const release = vi.spyOn(hold, 'release');
    const read = reader();
    expect(read(quotaRoot(signal(3)))).toBe('remember');
    expect(read(quotaRoot(signal(4)))).toBe('release');
    applyLocalGuardFromQuota(hold, FULL_AXIS, 'stop');
    expect(read(quotaRoot(signal(4)))).toBe('ignore');
    expect(release.mock.calls).toEqual([['cleanup']]);
    expect(hold.isHeld()).toBe(true);
    // Память процесса судит владельца так же, как запись в хранилище.
    expect(store.load('m0:d0')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('владелец неизвестен → молчит; номер чужой привязки читается как «номера нет»', () => {
    store.save('m0:d0', 9);
    expect(createSessionCleanupReader({ hold, store, owner: () => null, warn })(quotaRoot(signal(10)))).toBe('ignore');
    expect(reader()(quotaRoot(signal(2)))).toBe('remember');
    expect(hold.isHeld()).toBe(true);
    expect(store.load(OWNER)).toBe(2);
  });

  it('номер лежит в СВОЁМ ключе localStorage и переживает снятие удержания', () => {
    const memory = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v) });
    store = createLocalStorageSessionCleanupSeqStore();
    store.save(OWNER, 3);
    reader()(quotaRoot(signal(4)));
    expect([...memory.keys()]).toEqual([SESSION_CLEANUP_SEQ_STORE_KEY]);
    expect(createLocalStorageSessionCleanupSeqStore().load(OWNER)).toBe(4);
    // Битая запись: новый процесс номера не знает, а этот помнит свой (память процесса).
    memory.set(SESSION_CLEANUP_SEQ_STORE_KEY, '{broken');
    expect(createLocalStorageSessionCleanupSeqStore().load(OWNER)).toBeNull();
    expect(store.load(OWNER)).toBe(4);
    vi.unstubAllGlobals();
  });
});

describe('проводка: то же тело /quota, один запрос за цикл', () => {
  let hold: DeviceOverflowHold;
  let store: SessionCleanupSeqStore;
  let body: Record<string, unknown>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetBufferPolicyBridgeForTests();
    resetDeviceOverflowHoldWiringForTests();
    useNodeConnectionStore.setState({ hydrated: true, mode: 'paired', pairing: { token: 't', expiresAt: '2027-01-01T00:00:00.000Z', deviceId: 'd1', mediaToken: 'mt', mediaApiUrl: 'https://media.test', membraneId: 'm1', nodeId: 'n1', nodeLabel: 'node' } });
    hold = resetDeviceOverflowHoldForTests();
    store = createMemorySessionCleanupSeqStore();
    installDeviceOverflowHoldWiring(hold, store);
    fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    bindBufferPolicySourceToBackend(createServerStorageBackend({ baseUrl: 'https://media.test', deviceId: 'd1', mediaToken: 'mt' }));
  });

  afterEach(() => {
    resetDeviceOverflowHoldWiringForTests();
    useNodeConnectionStore.setState({ hydrated: false, mode: null, pairing: null });
    vi.unstubAllGlobals();
  });

  it('цикл = один GET; политика читается из того же тела; снятие — по номеру, не по месту', async () => {
    applyLocalGuardFromQuota(hold, FULL_AXIS, 'stop');
    body = quotaRoot(null);
    await refreshEffectiveOverflowPolicy();
    expect(hold.isHeld()).toBe(true);
    body = quotaRoot(signal(1));
    await refreshEffectiveOverflowPolicy();
    expect(hold.isHeld()).toBe(true);
    body = quotaRoot(signal(2));
    await refreshEffectiveOverflowPolicy();
    expect(hold.isHeld()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getEffectiveBufferPolicy()).toEqual({ policy: { mode: 'stop', params: null }, source: 'server' });
    expect(store.load(OWNER)).toBe(2);
  });

  it('пробы паузы держат буфер ≥ порога → страж возвращает удержание в том же цикле (политика stop)', async () => {
    store.save(OWNER, 1);
    applyLocalGuardFromQuota(hold, FULL_AXIS, 'stop');
    body = quotaRoot(signal(2), FULL_AXIS);
    await refreshEffectiveOverflowPolicy();
    expect(hold.isHeld()).toBe(false);
    expect(applyLocalGuardFromQuota(hold, FULL_AXIS, getEffectiveOverflowPolicy())).toBe('entered');
    expect(hold.isHeld()).toBe(true);
  });

  it('контракт номера: после снятия по N и возврата удержания стражем тот же N не снимает, N+1 — снимает', async () => {
    store.save(OWNER, 1);
    const release = vi.spyOn(hold, 'release');
    applyLocalGuardFromQuota(hold, FULL_AXIS, 'stop');
    body = quotaRoot(signal(2), FULL_AXIS);
    await refreshEffectiveOverflowPolicy();
    expect(release).toHaveBeenCalledTimes(1);
    applyLocalGuardFromQuota(hold, FULL_AXIS, getEffectiveOverflowPolicy());
    await refreshEffectiveOverflowPolicy();
    await refreshEffectiveOverflowPolicy();
    expect(hold.isHeld()).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    body = quotaRoot(signal(3), FULL_AXIS);
    await refreshEffectiveOverflowPolicy();
    expect(hold.isHeld()).toBe(false);
    expect(release.mock.calls).toEqual([['cleanup'], ['cleanup']]);
  });

  it('упавший /quota никого не снимает и подписчиков не зовёт; после снятия проводки читатель тела не получает', async () => {
    store.save(OWNER, 1);
    applyLocalGuardFromQuota(hold, FULL_AXIS, 'stop');
    const seen: unknown[] = [];
    const off = subscribeQuotaRawBody((raw) => seen.push(raw));
    body = quotaRoot(signal(2));
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify(body), { status: 503 }));
    await refreshEffectiveOverflowPolicy();
    expect(seen).toEqual([]);
    expect(hold.isHeld()).toBe(true);
    expect(getEffectiveBufferPolicy().source).toBe('sync_failed');

    resetDeviceOverflowHoldWiringForTests();
    await refreshEffectiveOverflowPolicy();
    off();
    // Мост тело прочитал и раздал — но читателя признака среди подписчиков уже нет.
    expect(seen).toEqual([body]);
    expect(hold.isHeld()).toBe(true);
    expect(store.load(OWNER)).toBe(1);
  });
});
