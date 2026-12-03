import { describe, expect, it, vi } from 'vitest';

import { PairService } from './pair.service';
import { hashAccessKeySecret } from '../membrane/access-key.util';

const now = new Date('2026-08-20T11:00:00.000Z');

const SMART_PARAMS = { thresholdPercent: 70, selection: 'largest_first', protectLabeled: true };

async function buildService(
  opts: {
    existingMediaDeviceId?: string;
    /** #2308: политика мембраны и галочка-привязка. */
    membranePolicy?: { mode: string; params: unknown; binding: boolean };
    devicePolicy?: { bufferPolicy: string; bufferPolicyParams: unknown };
    /** #2736: строка политики сессии мембраны (нет поля — строки нет) и свои колонки прибора. */
    membraneSession?: Record<string, unknown>;
    deviceSession?: Record<string, unknown>;
  } = {},
) {
  const accessKey = 'pair-secret';
  const secretHash = await hashAccessKeySecret(accessKey);
  const matchedKey = {
    id: 'paired-key-1',
    nodeId: 'node-1',
    secretHash,
    expiresAt: new Date('2030-08-20T15:00:00.000Z'),
    revokedAt: null,
  };
  const node = {
    id: 'node-1',
    label: 'Firebat',
    membrane: {
      id: 'membrane-1',
      user: { id: 'user-1', login: 'captain', role: 'user' },
      tariff: {
        id: 'free-v1',
        userStorageQuotaBytes: 1024n,
        bufferQuotaBytes: 2048n,
        datasetCatalogId: 'free-v1-catalog',
        maxUserWorkspaces: 3,
      },
    },
    device: opts.existingMediaDeviceId
      ? { mediaDeviceId: opts.existingMediaDeviceId, ...(opts.devicePolicy ?? {}), ...(opts.deviceSession ?? {}) }
      : null,
  };
  const prisma = {
    nodeAccessKey: { findMany: vi.fn(async () => [matchedKey]) },
    node: { findUnique: vi.fn(async () => node) },
    membraneBufferPolicy: {
      findUnique: vi.fn(async () => (opts.membranePolicy ? { membraneId: 'membrane-1', ...opts.membranePolicy } : null)),
    },
    membraneSessionPolicy: { findUnique: vi.fn(async () => opts.membraneSession ?? null) },
    device: {
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
    },
  };
  const authService = {
    createSessionForUserWithExpiry: vi.fn(async () => ({
      token: 'session-token',
      expiresAt: new Date('2026-08-20T12:00:00.000Z'),
    })),
  };
  const mediaBridge = {
    registerDevice: vi.fn(async () => ({
      id: 'media-device-1',
      name: 'Firebat',
      kind: 'other',
      createdAt: now.toISOString(),
      clientKey: {
        keyId: 'client-key-1',
        raw: 'client-token-new',
        createdAt: now.toISOString(),
        rotatedFrom: null,
      },
    })),
    issueClientKey: vi.fn(async () => ({
      keyId: 'client-key-2',
      raw: 'client-token-rotated',
      createdAt: now.toISOString(),
      rotatedFrom: 'client-key-1',
    })),
    ensureReservedCollections: vi.fn(async () => undefined),
    syncMembraneContext: vi.fn(async () => undefined),
  };
  const config = {
    MEDIA_API_TOKEN: 'service-token',
    MEDIA_PUBLIC_API_URL: 'http://media.local',
    SESSION_TTL_HOURS: 4,
  };
  const service = new PairService(
    prisma as never,
    authService as never,
    mediaBridge as never,
    config as never,
  );
  return { accessKey, service, prisma, mediaBridge };
}

describe('PairService.pair — ADR-0028 mediaToken', () => {
  it('новый media device возвращает client key вместо служебного MEDIA_API_TOKEN', async () => {
    const { accessKey, service, mediaBridge } = await buildService();

    const res = await service.pair(accessKey);

    expect(res.mediaToken).toBe('client-token-new');
    expect(res.mediaToken).not.toBe('service-token');
    expect(res.deviceId).toBe('media-device-1');
    expect(mediaBridge.registerDevice).toHaveBeenCalled();
    expect(mediaBridge.issueClientKey).not.toHaveBeenCalled();
  });

  it('re-pair existing media device rotates client key and returns the new raw key', async () => {
    const { accessKey, service, mediaBridge } = await buildService({
      existingMediaDeviceId: 'media-device-existing',
    });

    const res = await service.pair(accessKey, 'Firebat desktop');

    expect(res.deviceId).toBe('media-device-existing');
    expect(res.mediaToken).toBe('client-token-rotated');
    expect(mediaBridge.issueClientKey).toHaveBeenCalledWith('media-device-existing');
    expect(mediaBridge.registerDevice).not.toHaveBeenCalled();
  });
});

/**
 * Семантика привязки при ПРИВЯЗКЕ узла (#2308, M1, T13/T17): галочка стоит → новый прибор
 * слушает мембрану с первого контекста; снята → прибор получает свою настройку (нет строки →
 * stop). Кто чью строку слушает — доказано на чистом слое (`membrane/buffer-policy.test.ts`,
 * ветка «гейт снят»); здесь, сквозь живую привязку, — #2318 fail-closed: умная очистка в строке
 * при выключенном гейте до media не доезжает, едет stop. Порча: снять fail-closed → в контексте
 * регистрации/ре-пейринга уедет smart_cleanup → красный.
 */
describe('PairService.pair — политика переполнения в контексте (#2308)', () => {
  it('новый прибор при стоящей галочке: мембрана хранит умную очистку → регистрируется со stop (#2318 fail-closed)', async () => {
    const { accessKey, service, mediaBridge } = await buildService({
      membranePolicy: { mode: 'smart_cleanup', params: SMART_PARAMS, binding: true },
    });
    await service.pair(accessKey);
    const context = mediaBridge.registerDevice.mock.calls[0]![1] as { bufferPolicy?: unknown };
    expect(context.bufferPolicy).toEqual({ mode: 'stop', params: null });
  });

  it('новый прибор при снятой галочке регистрируется со stop — политика мембраны его не касается', async () => {
    const { accessKey, service, mediaBridge } = await buildService({
      membranePolicy: { mode: 'smart_cleanup', params: SMART_PARAMS, binding: false },
    });
    await service.pair(accessKey);
    const context = mediaBridge.registerDevice.mock.calls[0]![1] as { bufferPolicy?: unknown };
    expect(context.bufferPolicy).toEqual({ mode: 'stop', params: null });
  });

  it('старая мембрана без полей политики → stop (effective(⊥) = stop на дороге привязки)', async () => {
    const { accessKey, service, mediaBridge } = await buildService();
    await service.pair(accessKey);
    const context = mediaBridge.registerDevice.mock.calls[0]![1] as { bufferPolicy?: unknown };
    expect(context.bufferPolicy).toEqual({ mode: 'stop', params: null });
  });

  it('ре-пейринг при снятой галочке: своя строка прибора с умной очисткой → едет stop (#2318 fail-closed), не smart_cleanup', async () => {
    const { accessKey, service, mediaBridge } = await buildService({
      existingMediaDeviceId: 'media-device-existing',
      membranePolicy: { mode: 'stop', params: null, binding: false },
      devicePolicy: { bufferPolicy: 'smart_cleanup', bufferPolicyParams: SMART_PARAMS },
    });
    await service.pair(accessKey);
    expect(mediaBridge.syncMembraneContext).toHaveBeenCalledWith(
      'media-device-existing',
      expect.objectContaining({ bufferPolicy: { mode: 'stop', params: null } }),
    );
  });

  it('ре-пейринг при стоящей галочке — политика мембраны поверх настройки прибора', async () => {
    const { accessKey, service, mediaBridge } = await buildService({
      existingMediaDeviceId: 'media-device-existing',
      membranePolicy: { mode: 'stop', params: null, binding: true },
      devicePolicy: { bufferPolicy: 'smart_cleanup', bufferPolicyParams: SMART_PARAMS },
    });
    await service.pair(accessKey);
    expect(mediaBridge.syncMembraneContext).toHaveBeenCalledWith(
      'media-device-existing',
      expect.objectContaining({ bufferPolicy: { mode: 'stop', params: null } }),
    );
  });
});

/**
 * Политика сессии на дороге привязки (#2736, проверочный проход). До правки `PairService` строку
 * `MembraneSessionPolicy` не читал, и контекст регистрации / ре-пейринга уезжал БЕЗ `sessionPolicy`:
 * прибор, привязанный при стоящей галочке, политики мембраны не получал до следующей записи в кабинете.
 * Порча: убрать чтение строки из привязки → поля в контексте нет → все три зуба красные.
 */
describe('PairService.pair — политика сессии в контексте (#2736)', () => {
  const SHARED = { enabled: true, durationMinutes: 600, selectionLimit: 10000, criterion: 'spectral-variety' };
  const OWN = { sessionPolicyEnabled: true, sessionPolicyDurationMinutes: 90, sessionPolicySelectionLimit: 50, sessionPolicyCriterion: 'drone-likeness' };
  const OWN_POLICY = { enabled: true, durationMinutes: 90, selectionLimit: 50, criterion: 'drone-likeness' };
  const DEFAULTS = { enabled: false, durationMinutes: 240, selectionLimit: 200, criterion: 'loudness-over-floor' };
  const existing = { existingMediaDeviceId: 'media-device-existing', deviceSession: OWN };

  it('новый прибор при стоящей привязке регистрируется с политикой мембраны — ровно четыре поля, без binding', async () => {
    const { accessKey, service, mediaBridge, prisma } = await buildService({ membraneSession: { membraneId: 'membrane-1', ...SHARED, binding: true } });
    await service.pair(accessKey);
    expect((mediaBridge.registerDevice.mock.calls[0]![1] as { sessionPolicy?: unknown }).sessionPolicy).toEqual(SHARED);
    expect(prisma.membraneSessionPolicy.findUnique).toHaveBeenCalledWith({ where: { membraneId: 'membrane-1' } });
  });

  it('ре-пейринг при стоящей привязке: едет политика мембраны поверх своих колонок прибора', async () => {
    const { accessKey, service, mediaBridge } = await buildService({ ...existing, membraneSession: { ...SHARED, binding: true } });
    await service.pair(accessKey);
    expect(mediaBridge.syncMembraneContext).toHaveBeenCalledWith('media-device-existing', expect.objectContaining({ sessionPolicy: SHARED }));
  });

  it('строки мембраны нет или привязка снята: новому прибору едут умолчания, при ре-пейринге — свои колонки прибора', async () => {
    for (const membraneSession of [undefined, { ...SHARED, binding: false }]) {
      const fresh = await buildService({ membraneSession });
      await fresh.service.pair(fresh.accessKey);
      expect((fresh.mediaBridge.registerDevice.mock.calls[0]![1] as { sessionPolicy?: unknown }).sessionPolicy).toEqual(DEFAULTS);
      const again = await buildService({ ...existing, membraneSession });
      await again.service.pair(again.accessKey);
      expect(again.mediaBridge.syncMembraneContext).toHaveBeenCalledWith('media-device-existing', expect.objectContaining({ sessionPolicy: OWN_POLICY }));
    }
  });
});
