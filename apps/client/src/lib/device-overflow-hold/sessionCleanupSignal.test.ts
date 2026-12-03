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
    memory.set(SESSION_CLEANUP_SEQ_STORE_KEY, '{broken');
    expect(store.load(OWNER)).toBeNull();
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
});
