import { describe, expect, it, vi } from 'vitest';

import { RECORDING_SESSION_SYSTEM_KEY } from '../recording-sessions/close/buffer-full-close';
import { sessionFolderId } from '../recording-sessions/folder/session-folder';
import { CollectionsController } from './collections.controller.js';
import { CollectionsService } from './collections.service';

describe('папка сессии записи в дверях наборов (#2736 r1a; M4 К1)', () => {
  const at = new Date('2026-12-02T09:00:00Z');
  const folder = { id: sessionFolderId('s1'), deviceId: 'device-1', name: 'Сессия №1', kind: 'system', systemKey: RECORDING_SESSION_SYSTEM_KEY, createdAt: at, updatedAt: at };
  const prisma = { collection: { findMany: vi.fn(async () => [{ ...folder, _count: { samples: 3 } }]), findFirst: vi.fn(async () => folder), delete: vi.fn() } };
  const controller = new CollectionsController(new CollectionsService(prisma as never), {} as never, {} as never);

  it('список наборов прибора отдаёт папку с kind system и systemKey recording-session', async () => {
    expect(await controller.list('device-1')).toEqual([expect.objectContaining({ id: 'session-s1', kind: 'system', systemKey: 'recording-session', sampleCount: 3 })]);
  });

  it('публичная дверь удаления набора папку сессии отвергает и строку не трогает', async () => {
    await expect(controller.remove('device-1', folder.id)).rejects.toThrow('Cannot delete reserved collection');
    expect(prisma.collection.delete).not.toHaveBeenCalled();
  });
});

describe('CollectionsController.ensureReserved', () => {
  it('returns reserved collections without awaiting catalog provisioning', async () => {
    const collections = [{ id: '__buffer__' }];
    const collectionsService = {
      ensureReserved: vi.fn(async () => collections),
    };
    const catalogProvision = {
      provisionTariffCatalogIfNeeded: vi.fn(() => new Promise<void>(() => {})),
    };
    const firstWave = {};
    const controller = new CollectionsController(
      collectionsService as never,
      catalogProvision as never,
      firstWave as never,
    );

    await expect(controller.ensureReserved('device-1')).resolves.toBe(collections);
    expect(catalogProvision.provisionTariffCatalogIfNeeded).toHaveBeenCalledWith('device-1');
  });

  it('plugin list and toggle are owned by media home after collection ownership check', async () => {
    const collectionsService = {
      getOwned: vi.fn(async () => ({ id: 'c1', deviceId: 'device-1' })),
    };
    const firstWave = {
      mountTargetId: 'background-media/collections',
      getPluginStates: vi.fn(() => [
        { manifest: { id: 'membrana.showcase.library-chart-list', kind: 'showcase' }, enabled: true },
      ]),
      setPluginEnabled: vi.fn(),
    };
    const controller = new CollectionsController(
      collectionsService as never,
      {} as never,
      firstWave as never,
    );

    await expect(controller.listPlugins('device-1', 'c1')).resolves.toEqual({
      mountTarget: 'background-media/collections',
      plugins: [{ manifest: { id: 'membrana.showcase.library-chart-list', kind: 'showcase' }, enabled: true }],
    });
    await expect(controller.setPluginEnabled('device-1', 'c1', 'membrana.showcase.library-chart-list', { enabled: false })).resolves.toEqual({ ok: true });

    expect(collectionsService.getOwned).toHaveBeenCalledWith('device-1', 'c1');
    expect(firstWave.setPluginEnabled).toHaveBeenCalledWith('membrana.showcase.library-chart-list', false);
  });
});
