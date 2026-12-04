/**
 * Гонка «пометка человека против сноса папки» на НАСТОЯЩЕМ Postgres (#2736 блок t1b).
 *
 * Пометка = `isPinnedByHuman` из `@membrana/media-library-service`: метка не-`unlabeled` (здесь `drone`). Снос судит её
 * на строках, которые вернул порт `lockFolderSamples` (`Collection FOR UPDATE`, затем `Sample … FOR UPDATE`).
 * Боевой путь пометки — `SamplesService.updateLabelNotes`: сервис собран настоящим, с живым Prisma; прочие его
 * зависимости этому методу не нужны (метод трогает только `prisma`) и поданы пустыми.
 *
 * Ожидание — только наблюдением (`pg_stat_activity`: `wait_event_type = 'Lock'` и держатель в `pg_blocking_pids`),
 * таймаут опроса — аварийная сетка. Без `DATABASE_URL` файл пропускается; при `MEDIA_INTEGRATION_REQUIRED=1` — отказ.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RECORDING_SESSION_SYSTEM_KEY } from '../../../src/modules/recording-sessions/close/buffer-full-close';
import { sessionFolderId } from '../../../src/modules/recording-sessions/folder/session-folder';
import { evictSessionFolder, lockFolderSamples, type LockFolderSamples, type LockedSample } from '../../../src/modules/recording-sessions/ring/ring-evict';
import { SamplesService } from '../../../src/modules/samples/samples.service';
import { PrismaClient } from '../../../src/prisma/client';

const URL_ = process.env.DATABASE_URL;
if (!URL_ && process.env.MEDIA_INTEGRATION_REQUIRED === '1') {
  throw new Error('MEDIA_INTEGRATION_REQUIRED=1, а DATABASE_URL нет: в CI зуб гонки пометки обязан исполниться, а не пропуститься');
}
const one = (url: string) => `${url}${url.includes('?') ? '&' : '?'}connection_limit=1`;
const WAIT_LIMIT_MS = 10_000;
const TX = { timeout: 30_000, maxWait: 10_000 };

describe.skipIf(!URL_)('гонка «пометка против сноса» на настоящем Postgres (#2736 t1b)', () => {
  let a: PrismaClient; // A — уборщик: боевое вытеснение
  let b: PrismaClient; // B — человек: боевая пометка; одно соединение — pid известен заранее
  let c: PrismaClient; // C — контроль замка: держит неподтверждённый прямой UPDATE
  let obs: PrismaClient; // наблюдатель и прибор
  const devices: string[] = [];

  beforeAll(async () => {
    a = new PrismaClient({ datasourceUrl: URL_, transactionOptions: TX });
    b = new PrismaClient({ datasourceUrl: one(URL_!) });
    c = new PrismaClient({ datasourceUrl: one(URL_!), transactionOptions: TX });
    obs = new PrismaClient({ datasourceUrl: URL_ });
    // isolationLevel не задаём: боевой снос берёт умолчание базы, и проверять надо его, а не подставленный уровень.
    const [row] = await a.$queryRaw<{ default_transaction_isolation: string }[]>`SHOW default_transaction_isolation`;
    expect(row?.default_transaction_isolation, 'зубы гонки написаны под READ COMMITTED: смена умолчания стенда обязана краснеть').toBe('read committed');
  });
  afterAll(async () => {
    for (const deviceId of devices) {
      await obs.sessionFolderEviction.deleteMany({ where: { deviceId } });
      await obs.device.deleteMany({ where: { id: deviceId } });
    }
    await Promise.all([a?.$disconnect(), b?.$disconnect(), c?.$disconnect(), obs?.$disconnect()]);
  });

  /** Боевой путь пометки человека. Нужен только `prisma` — остальное сервису в этом методе не нужно. */
  const markByHuman = (deviceId: string, sampleId: string) =>
    new SamplesService(b as never, null as never, null as never, null as never, null as never, null as never).updateLabelNotes(deviceId, sampleId, { label: 'drone' });

  /** Прибор, закрытая сессия, её папка с двумя непомеченными пробами. */
  async function seed() {
    const deviceId = randomUUID();
    const sessionId = randomUUID();
    const folderId = sessionFolderId(sessionId);
    devices.push(deviceId);
    await obs.device.create({ data: { id: deviceId, name: 't1b-pin-race', kind: 'microphone' } });
    await obs.recordingSession.create({ data: { id: sessionId, deviceId, seq: 1, state: 'closed', startedAt: new Date(0), closedAt: new Date(1000), policySnapshot: {}, folderCollectionId: folderId } });
    await obs.collection.create({ data: { id: folderId, deviceId, name: 'Сессия №1', kind: 'system', systemKey: RECORDING_SESSION_SYSTEM_KEY } });
    await obs.sample.createMany({
      data: ['s1', 's2'].map((title) => ({ deviceId, collectionId: folderId, title, class: 'probe', label: 'unlabeled' as const, source: 'mic_recording' as const, durationSec: 1,
        sampleRate: 16_000, channels: 1, audioFormat: 'wav' as const, contentType: 'audio/wav', sizeBytes: 1, storageRef: `blob/${deviceId}/${title}` })),
    });
    const { id: sampleId } = await obs.sample.findFirstOrThrow({ where: { deviceId, collectionId: folderId }, orderBy: { id: 'asc' } });
    return { deviceId, sessionId, folderId, sampleId, victim: { id: sessionId, deviceId, folderCollectionId: folderId, folderEvictedAt: null } };
  }
  type Seed = Awaited<ReturnType<typeof seed>>;

  const noBlobs = { removeWithProof: async () => ({ action: 'removed' as const, bytesFreed: 1 }) };
  const evict = (lock: LockFolderSamples, s: Seed) => evictSessionFolder({ prisma: a as never, blobs: noBlobs as never, lock }, s.victim, { id: randomUUID() }, new Date());
  const pidOf = async (client: Pick<PrismaClient, '$queryRaw'>) => (await client.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
  const folderSamples = (s: Seed) => obs.sample.count({ where: { deviceId: s.deviceId, collectionId: s.folderId } });
  const folderAlive = (s: Seed) => obs.collection.count({ where: { deviceId: s.deviceId, id: s.folderId } });

  /** Ждёт, пока `waiter` стоит на замке, который держит `holder`. Наблюдение, не «подождать N мс». Повтор t1a, узко. */
  async function waitUntilBlocked(waiter: number, holder: number) {
    for (const deadline = Date.now() + WAIT_LIMIT_MS; Date.now() < deadline; await new Promise((r) => setTimeout(r, 25))) {
      const rows = await obs.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE pid = ${waiter}::int AND wait_event_type = 'Lock' AND ${holder}::int = ANY(pg_blocking_pids(pid))`;
      if (rows.length > 0) return;
    }
    throw new Error(`соединение ${waiter} не встало в ожидание замка ${holder} за ${WAIT_LIMIT_MS} мс`);
  }

  /**
   * Зуб (C), контроль замка. C открывает транзакцию и ПРЯМЫМ UPDATE ставит пометку, не фиксируя (это контроль
   * замка, не боевой путь: держать открытую транзакцию боевой путь не умеет). Снос вызывает порт и обязан встать
   * в ожидание на `FOR UPDATE` строк проб, держатель — C. C фиксирует → порт читает свежую версию → `skipped_pinned`.
   */
  async function lockControl(lock: LockFolderSamples) {
    const s = await seed();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: (pid: number) => void;
    const cHolds = new Promise<number>((r) => (held = r));
    const cTx = c.$transaction(async (ctx) => {
      await ctx.$executeRaw`UPDATE "Sample" SET "label" = 'drone' WHERE "id" = ${s.sampleId}::uuid`;
      held(await pidOf(ctx));
      await gate;
    });
    let aStarted!: (pid: number) => void;
    const aPidP = new Promise<number>((r) => (aStarted = r));
    let ev: Promise<unknown> | undefined;
    try {
      const cPid = await Promise.race([cHolds, cTx.then(() => Promise.reject(new Error('C завершилась, не взяв строку')))]);
      const wrapped: LockFolderSamples = async (tx, deviceId, collectionId) => (aStarted(await pidOf(tx)), lock(tx, deviceId, collectionId));
      ev = evict(wrapped, s);
      await waitUntilBlocked(await Promise.race([aPidP, ev.then(() => Promise.reject(new Error('снос прошёл, не дойдя до порта')))]), cPid);
      release();
      await cTx;
      const { result } = (await ev) as { result: string }; // исход — узнаваемым текстом: мутант краснеет на нём, а не по чужой причине
      if (result !== 'skipped_pinned') throw new Error(`исход сноса ${result}, ожидался skipped_pinned`);
    } finally {
      release(); // C не бросаем висеть ни на зелёном, ни на красном пути
      await cTx.catch(() => undefined);
      await ev?.catch(() => undefined);
    }
    expect(await folderSamples(s)).toBe(2);
    expect(await folderAlive(s)).toBe(1);
    expect((await obs.sample.findUniqueOrThrow({ where: { id: s.sampleId } })).label).toBe('drone');
  }

  it('предмет: `drone` — пометка, `unlabeled` — нет (тот же предикат, что у сноса)', async () => {
    const { isPinnedByHuman } = await import('@membrana/media-library-service');
    expect(isPinnedByHuman({ label: 'drone' } as never)).toBe(true);
    expect(isPinnedByHuman({ label: 'unlabeled' } as never)).toBe(false);
  });

  it('(A) боевая пометка, зафиксированная между снимком и замком, — skipped_pinned; ни одна проба не снята', async () => {
    const s = await seed();
    const wrapped: LockFolderSamples = async (tx, deviceId, collectionId) => {
      await markByHuman(deviceId, s.sampleId); // снимок уже снят; пометка фиксируется до замка
      return lockFolderSamples(tx, deviceId, collectionId);
    };
    expect(await evict(wrapped, s)).toEqual({ result: 'skipped_pinned' });
    expect(await folderSamples(s)).toBe(2);
    expect(await folderAlive(s)).toBe(1);
    expect((await obs.sessionFolderEviction.findFirstOrThrow({ where: { victimSessionId: s.sessionId } })).status).toBe('skipped_pinned');
    expect((await obs.recordingSession.findUniqueOrThrow({ where: { id: s.sessionId } })).folderEvictedAt).toBeNull();
  });

  it('(B) снос держит замок: боевая пометка ждёт, после фиксации сноса — «не найдено», не тихий успех', async () => {
    const s = await seed();
    const bPid = await pidOf(b);
    let late: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
    const wrapped: LockFolderSamples = async (tx, deviceId, collectionId) => {
      const locked: LockedSample[] = await lockFolderSamples(tx, deviceId, collectionId);
      late = markByHuman(deviceId, s.sampleId).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
      await waitUntilBlocked(bPid, await pidOf(tx));
      return locked;
    };
    try {
      expect(await evict(wrapped, s)).toMatchObject({ result: 'evicted' });
    } finally {
      await late;
    }
    const outcome = (await late)!;
    expect(outcome.ok).toBe(false);
    expect((outcome as { error: { code?: string } }).error.code).toBe('P2025');
    expect(await folderSamples(s)).toBe(0);
    expect(await folderAlive(s)).toBe(0);
    expect(await obs.sample.count({ where: { id: s.sampleId } })).toBe(0);
  });

  it('(C) контроль замка: неподтверждённая пометка держит порт; после фиксации — skipped_pinned, проба цела', async () => {
    await lockControl(lockFolderSamples);
  });

  it('(D) без пометки снос проходит', async () => {
    const s = await seed();
    expect(await evict(lockFolderSamples, s)).toMatchObject({ result: 'evicted' });
    expect(await folderSamples(s)).toBe(0);
    expect(await folderAlive(s)).toBe(0);
  });

  // Мутанты порта — красный в каждом прогоне: зуб (C) обязан отказать на сломанном замке.
  const lockCollection = (tx: Parameters<LockFolderSamples>[0], deviceId: string, collectionId: string) =>
    tx.$queryRaw`SELECT 1 FROM "Collection" WHERE "deviceId" = ${deviceId}::uuid AND "id" = ${collectionId} FOR UPDATE`;
  const readSamples = (tx: Parameters<LockFolderSamples>[0], deviceId: string, collectionId: string) =>
    tx.$queryRaw<LockedSample[]>`SELECT "id"::text AS "id", "storageRef", "notes", "label"::text AS "label" FROM "Sample" WHERE "deviceId" = ${deviceId}::uuid AND "collectionId" = ${collectionId} ORDER BY "id"`;
  const m1NoSampleLock: LockFolderSamples = async (tx, deviceId, collectionId) => (await lockCollection(tx, deviceId, collectionId), readSamples(tx, deviceId, collectionId));
  const m2ReadBeforeLock: LockFolderSamples = async (tx, deviceId, collectionId) => {
    const stale = await readSamples(tx, deviceId, collectionId);
    await lockFolderSamples(tx, deviceId, collectionId);
    return stale;
  };

  it('мутант (m1) «пробы без FOR UPDATE»: зуб (C) краснеет', async () => {
    await expect(lockControl(m1NoSampleLock)).rejects.toThrow(/^исход сноса evicted, ожидался skipped_pinned$/u);
  });

  it('мутант (m2) «прочитано до замка, возвращено старое»: зуб (C) краснеет', async () => {
    await expect(lockControl(m2ReadBeforeLock)).rejects.toThrow(/^исход сноса evicted, ожидался skipped_pinned$/u);
  });
});
