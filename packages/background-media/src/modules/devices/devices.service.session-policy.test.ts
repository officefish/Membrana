/**
 * Зубы приёма политики сессий записи (эпик #2736, блок s0 — носители, машины нет).
 * Порчи: сдвинуть границу 30/600 → красный; принять критерий вне словаря → красный; взять
 * `sessionEnabledAt` у клиента или сбросить его при выключении → красный; затереть поле, которого
 * в разноске нет → красный; посчитать `sessionCleanup` вместо `null` → красный.
 */
import { describe, expect, it, vi } from 'vitest';

import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { SESSION_POLICY_DENY_REASON } from './session-policy';

const CONFIG = {
  MEDIA_USER_STORAGE_QUOTA_BYTES_PER_DEVICE: 1_000,
  MEDIA_BUFFER_QUOTA_BYTES_PER_DEVICE: 2_000,
  MEDIA_DEFAULT_DATASET_CATALOG_ID: 'catalog-free',
  MEDIA_DEFAULT_MAX_USER_WORKSPACES: 3,
} as never;

const CONTEXT = { membraneId: 'm-1', userStorageQuotaBytes: '10000', bufferQuotaBytes: '2000', datasetCatalogId: 'catalog-checkpoint' };
const SESSION_KEYS = ['sessionPolicyEnabled', 'sessionDurationMinutes', 'sessionSelectionLimit', 'sessionCriterion', 'sessionEnabledAt'];
const EARLIER = new Date('2026-12-01T00:00:00Z');

function makeService(over: Record<string, unknown> = {}) {
  const row = {
    id: 'dev-1',
    name: 'lab',
    kind: 'other',
    createdAt: EARLIER,
    membraneId: 'm-1',
    tariffContractVersion: 2,
    bufferPolicy: 'stop',
    bufferPolicyParams: null,
    sessionPolicyEnabled: false,
    sessionEnabledAt: null,
    ...over,
  };
  const prisma = {
    device: {
      findUnique: vi.fn(async () => row),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => ({ ...row, ...args.data })),
    },
    sample: { findMany: vi.fn(async () => []) },
    deviceWorkspace: { count: vi.fn(async () => 0) },
  };
  const service = new DevicesService(prisma as never, CONFIG, {} as never);
  /** Разноска и то, что ушло в `update` (или `null`, если записи не было). */
  const sync = async (patch: Record<string, unknown>) => {
    const result = await service.syncMembraneContext('dev-1', { ...CONTEXT, ...patch });
    const data = prisma.device.update.mock.calls.at(-1)?.[0].data ?? null;
    return { result, data };
  };
  return { service, sync };
}

describe('политика сессий: границы приёма', () => {
  it.each([
    { sessionDurationMinutes: 29 },
    { sessionDurationMinutes: 601 },
    { sessionDurationMinutes: 240.5 },
    { sessionDurationMinutes: '240' },
    { sessionSelectionLimit: 0 },
    { sessionSelectionLimit: 10_001 },
    { sessionCriterion: 'loudest' },
    { sessionEnabled: 'true' },
  ])('отказ %o — доменный, в базу ничего не пишется', async (patch) => {
    const { result, data } = await makeService().sync(patch);
    expect(result).toEqual({ ok: false, reason: SESSION_POLICY_DENY_REASON });
    expect(data).toBeNull();
  });

  it.each([
    { sessionDurationMinutes: 30 },
    { sessionDurationMinutes: 600 },
    { sessionSelectionLimit: 1 },
    { sessionSelectionLimit: 10_000 },
    { sessionCriterion: 'spectral-variety' },
    { sessionCriterion: 'drone-likeness' },
  ])('приём %o — и только это поле: остальные колонки сессии не тронуты', async (patch) => {
    const { result, data } = await makeService().sync(patch);
    expect(result.ok).toBe(true);
    expect(data).toMatchObject(patch);
    expect(SESSION_KEYS.filter((k) => k in data!)).toEqual(Object.keys(patch));
  });

  it('разноска без полей сессии (старый кабинет) колонок сессии не касается', async () => {
    const { data } = await makeService({ sessionPolicyEnabled: true }).sync({});
    expect(SESSION_KEYS.filter((k) => k in data!)).toEqual([]);
  });
});

describe('политика сессий: sessionEnabledAt ставит только сервер', () => {
  it('false → true: now(); true → true: не тронут; true → false: не сброшен', async () => {
    const before = Date.now();
    const on = await makeService().sync({ sessionEnabled: true });
    expect(on.data!.sessionPolicyEnabled).toBe(true);
    expect((on.data!.sessionEnabledAt as Date).getTime()).toBeGreaterThanOrEqual(before);

    const enabled = { sessionPolicyEnabled: true, sessionEnabledAt: EARLIER };
    const again = await makeService(enabled).sync({ sessionEnabled: true });
    expect('sessionEnabledAt' in again.data!).toBe(false);

    const off = await makeService(enabled).sync({ sessionEnabled: false });
    expect(off.data!.sessionPolicyEnabled).toBe(false);
    expect('sessionEnabledAt' in off.data!).toBe(false);
  });

  it('значение от клиента не принимается: ни сервисом, ни контроллером', async () => {
    const forged = '2020-01-01T00:00:00.000Z';
    const kept = await makeService().sync({ sessionEnabledAt: forged, sessionDurationMinutes: 60 });
    expect('sessionEnabledAt' in kept.data!).toBe(false);
    const turnedOn = await makeService().sync({ sessionEnabledAt: forged, sessionEnabled: true });
    expect((turnedOn.data!.sessionEnabledAt as Date).toISOString()).not.toBe(forged);

    const devices = { syncMembraneContext: vi.fn(async () => ({ ok: false, reason: SESSION_POLICY_DENY_REASON })) };
    const membrane = { ...CONTEXT, sessionEnabled: true, sessionDurationMinutes: 60, sessionEnabledAt: forged };
    await new DevicesController(devices as never).syncMembrane('dev-1', { membrane } as never);
    const passed = (devices.syncMembraneContext.mock.calls[0] as unknown[])[1];
    expect(passed).toMatchObject({ sessionEnabled: true, sessionDurationMinutes: 60 });
    expect(passed).not.toHaveProperty('sessionEnabledAt');
  });
});

describe('/quota: провод sessionCleanup', () => {
  it('поле корня есть и равно null — и при включённой политике тоже', async () => {
    expect((await makeService().service.getQuota('dev-1')).sessionCleanup).toBeNull();
    const enabled = makeService({ sessionPolicyEnabled: true, sessionEnabledAt: EARLIER });
    expect(await enabled.service.getQuota('dev-1')).toHaveProperty('sessionCleanup', null);
  });
});
