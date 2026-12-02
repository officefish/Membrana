/**
 * Зубы стыка проб с сессиями записи (#2736 m2, часть 2; M3 П9, M4 К8): отказ приёма по полному буферу просит
 * закрытие сессии, не меняя ответа загрузке; публичный внос проб в папку сессии закрыт.
 * Порчи, проверенные красным: убрать `try/catch` вокруг просьбы → «сбой просьбы ответ не меняет»; просить на любой
 * оси → «полное хранилище сессию не трогает»; снять проверку папки сессии → три зуба охраны.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RECORDING_SESSION_FOLDER_REFUSAL } from '../recording-sessions/close/buffer-full-close';
import { OverflowEpisodeRegistry } from './overflow-episode-registry';
import { SamplesService } from './samples.service';

type Row = Record<string, unknown>;
const COLLECTIONS: Record<string, { id: string; kind: 'buffer' | 'user' | 'system'; systemKey: string | null }> = {
  buffer: { id: 'buffer', kind: 'buffer', systemKey: null },
  user: { id: 'user', kind: 'user', systemKey: null },
  folder: { id: 'session-1', kind: 'system', systemKey: 'recording-session' },
};
const quota = (bufferUsed: number, userUsed: number) => ({
  buffer: { usedBytes: bufferUsed, limitBytes: 1000, backend: 'server' as const },
  userStorage: { usedBytes: userUsed, limitBytes: 1000, backend: 'server' as const },
  bufferPolicy: { mode: 'stop', params: null },
});
const sampleRow = (id: string) => ({ id, deviceId: 'dev', collectionId: 'buffer', title: id, class: 'unclassified', label: 'unlabeled', source: 'mic_recording', durationSec: 1, sampleRate: 48_000, channels: 1, audioFormat: 'wav', contentType: 'audio/wav', sizeBytes: 100, storageRef: `ref/${id}`, notes: null, createdAt: new Date(0), collection: COLLECTIONS.buffer });

function make(sessions: Row[] = []) {
  const updateMany = vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
    const hit = sessions.filter((s) => Object.entries(where).every(([k, v]) => s[k] === v));
    return { count: hit.map((s) => Object.assign(s, data)).length };
  });
  const prisma = {
    recordingSession: { updateMany },
    sample: {
      create: vi.fn(async ({ data }: { data: Row }) => ({ ...sampleRow('new'), ...data })),
      findFirst: vi.fn(async () => sampleRow('s1')),
      findMany: vi.fn(async () => [sampleRow('s1')]),
      update: vi.fn(async ({ data }: { data: Row }) => ({ ...sampleRow('s1'), ...data })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  const devices = { getQuota: vi.fn(async () => quota(0, 0)) };
  const collections = { getOwned: vi.fn(async (_deviceId: string, id: string) => Object.values(COLLECTIONS).find((c) => c.id === id)!) };
  const blobs = { buildStorageRef: vi.fn(() => 'ref/new'), write: vi.fn(), delete: vi.fn() };
  const audio = { parseUpload: vi.fn(async () => ({ durationSec: 1, sampleRate: 48_000, channels: 1, audioFormat: 'wav', contentType: 'audio/wav', sizeBytes: 100 })) };
  const service = new SamplesService(prisma as never, collections as never, devices as never, blobs as never, audio as never, new OverflowEpisodeRegistry(() => new Date(0)));
  const upload = (collectionId: string) => service.uploadOrRefuse('dev', collectionId, Buffer.from('wav'), 'audio/wav');
  return { service, prisma, devices, sessions, updateMany, upload };
}

const running = (over: Row = {}): Row => ({ id: 's1', deviceId: 'dev', state: 'running', closeRequestReason: null, closeRequestedAt: null, ...over });

describe('отказ приёма по полному буферу просит закрытие сессии (П9)', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-02T10:00:00.000Z') }));

  it('первый отказ ставит причину один раз; второй отказ время не двигает; ответ загрузке — тот же отказ', async () => {
    const w = make([running()]);
    w.devices.getQuota.mockResolvedValue(quota(950, 0));
    const first = await w.upload('buffer');
    vi.setSystemTime(new Date('2026-12-02T10:05:00.000Z'));
    const second = await w.upload('buffer');
    expect(w.sessions[0]).toMatchObject({ state: 'running', closeRequestReason: 'device_buffer_full', closeRequestedAt: new Date('2026-12-02T10:00:00.000Z') });
    expect(first).toMatchObject({ ok: false, reason: 'device_buffer_full', buffer: { usedBytes: 950, limitBytes: 1000 }, overflowPolicy: 'stop' });
    expect(second).toEqual(first);
    expect(Object.keys(first).sort()).toEqual(['buffer', 'ok', 'overflowAt', 'overflowId', 'overflowPolicy', 'reason', 'userStorage']);
  });

  it('чужая причина не перезаписывается; сессии нет или она в паузе — no-op', async () => {
    const w = make([running({ closeRequestReason: 'duration', closeRequestedAt: new Date(5) }), running({ id: 's0', state: 'pause' })]);
    w.devices.getQuota.mockResolvedValue(quota(950, 0));
    const before = JSON.stringify(w.sessions);
    expect((await w.upload('buffer')).ok).toBe(false);
    expect(JSON.stringify(w.sessions)).toBe(before);
  });

  it('сбой просьбы ответ загрузке не меняет: промис разрешается тем же отказом', async () => {
    const [w, broken] = [make([running()]), make([running()])];
    for (const world of [w, broken]) world.devices.getQuota.mockResolvedValue(quota(950, 0));
    broken.updateMany.mockRejectedValue(new Error('db down'));
    const [fine, refused] = [await w.upload('buffer'), await broken.upload('buffer')];
    expect(refused).toEqual({ ...fine, overflowId: expect.any(String) });
    expect(broken.sessions[0]!.closeRequestReason).toBeNull();
  });

  it('полное хранилище и успешная загрузка сессию не трогают', async () => {
    const w = make([running()]);
    w.devices.getQuota.mockResolvedValue(quota(0, 950));
    expect(await w.upload('user')).toMatchObject({ ok: false, reason: 'user_storage_full' });
    w.devices.getQuota.mockResolvedValue(quota(0, 0));
    expect((await w.upload('buffer')).ok).toBe(true);
    expect(w.updateMany).not.toHaveBeenCalled();
  });
});

describe('охрана папки сессии: публичный внос закрыт (К8)', () => {
  const refusal = { response: { code: RECORDING_SESSION_FOLDER_REFUSAL }, status: 400 };

  it('загрузка, move и moveBatch в папку сессии — отказ с именованной причиной, ни одной записи', async () => {
    const w = make();
    await expect(w.upload('session-1')).rejects.toMatchObject(refusal);
    await expect(w.service.move('dev', 's1', 'session-1')).rejects.toMatchObject(refusal);
    await expect(w.service.moveBatch('dev', ['s1'], 'session-1')).rejects.toMatchObject(refusal);
    await expect(w.service.moveBatch('dev', ['s1'], 'session-1', { dryRun: true })).rejects.toMatchObject(refusal);
    for (const write of [w.prisma.sample.create, w.prisma.sample.update, w.prisma.sample.updateMany]) expect(write).not.toHaveBeenCalled();
    expect(RECORDING_SESSION_FOLDER_REFUSAL).toBe('recording_session_folder_internal_only');
  });

  it('в обычный пользовательский набор — как прежде', async () => {
    const w = make();
    expect((await w.upload('user')).ok).toBe(true);
    expect(await w.service.move('dev', 's1', 'user')).toMatchObject({ id: 's1', collectionId: 'user' });
    expect((await w.service.moveBatch('dev', ['s1'], 'user', { dryRun: true })).plan).toMatchObject({ willMove: 1, willStay: 0 });
  });
});
