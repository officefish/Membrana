/**
 * Замок папки сессии на НАСТОЯЩЕМ Postgres (#2736 блок t1a).
 *
 * Все зубы кольца в `src/` живут на подставной памяти, где `FOR UPDATE` не исполняется. Здесь — боевые
 * `evictSessionFolder` и `lockFolderSamples` на живой базе (в CI — postgres:16 шага `Media migrations`).
 *
 * ГОНКА ДЕТЕРМИНИРОВАНА, НЕ ПО ЧАСАМ. Порт замка обёрнут: сначала боевой замок, затем вставка соседа B в папку,
 * затем ОЖИДАНИЕ, пока третье соединение не увидит в `pg_stat_activity` у B `wait_event_type = 'Lock'` и A среди
 * `pg_blocking_pids(B)`. Только после этого порт возвращает управление и A снимает папку. Таймаут опроса —
 * аварийная сетка для красного («B не встал в ожидание»), а не мерило: на зелёном пути он не истекает.
 *
 * Без `DATABASE_URL` файл пропускается; при `MEDIA_INTEGRATION_REQUIRED=1` (шаг CI) отсутствие базы — отказ.
 * Каждый зуб заводит свой прибор со случайным id и сносит его за собой (каскад + строки вытеснения по прибору).
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RECORDING_SESSION_SYSTEM_KEY } from '../../../src/modules/recording-sessions/close/buffer-full-close';
import { sessionFolderId } from '../../../src/modules/recording-sessions/folder/session-folder';
import { evictSessionFolder, lockFolderSamples, type LockFolderSamples } from '../../../src/modules/recording-sessions/ring/ring-evict';
import { PrismaClient } from '../../../src/prisma/client';

const URL_ = process.env.DATABASE_URL;
if (!URL_ && process.env.MEDIA_INTEGRATION_REQUIRED === '1') {
  throw new Error('MEDIA_INTEGRATION_REQUIRED=1, а DATABASE_URL нет: в CI зуб замка обязан исполниться, а не пропуститься');
}
const withParam = (url: string, p: string) => `${url}${url.includes('?') ? '&' : '?'}${p}`;
const WAIT_LIMIT_MS = 10_000;

describe.skipIf(!URL_)('замок папки сессии на настоящем Postgres (#2736 t1a)', () => {
  let a: PrismaClient; // A — уборщик: боевое вытеснение
  let b: PrismaClient; // B — сосед: вставка пробы; одно соединение, чтобы его pid был известен заранее
  let obs: PrismaClient; // наблюдатель: pg_stat_activity / pg_locks
  const devices: string[] = [];

  beforeAll(async () => {
    // Окно транзакции шире сетки ожидания: красный должен прийти от опроса, а не от таймаута Prisma.
    a = new PrismaClient({ datasourceUrl: URL_, transactionOptions: { timeout: 30_000, maxWait: 10_000 } });
    b = new PrismaClient({ datasourceUrl: withParam(URL_!, 'connection_limit=1') });
    obs = new PrismaClient({ datasourceUrl: URL_ });
  });
  afterAll(async () => {
    for (const deviceId of devices) {
      await obs.sessionFolderEviction.deleteMany({ where: { deviceId } });
      await obs.device.deleteMany({ where: { id: deviceId } });
    }
    await Promise.all([a?.$disconnect(), b?.$disconnect(), obs?.$disconnect()]);
  });

  const sampleRow = (deviceId: string, collectionId: string, title: string) => ({
    deviceId, collectionId, title, class: 'probe', label: 'unlabeled' as const, source: 'mic_recording' as const, durationSec: 1,
    sampleRate: 16_000, channels: 1, audioFormat: 'wav' as const, contentType: 'audio/wav', sizeBytes: 1, storageRef: `blob/${deviceId}/${title}`,
  });

  /** Прибор, закрытая сессия, её папка (две пробы), чужой набор человека с одной пробой. */
  async function seed() {
    const deviceId = randomUUID();
    const sessionId = randomUUID();
    const folderId = sessionFolderId(sessionId);
    devices.push(deviceId);
    await obs.device.create({ data: { id: deviceId, name: 't1a-ring-lock', kind: 'microphone' } });
    await obs.recordingSession.create({ data: { id: sessionId, deviceId, seq: 1, state: 'closed', startedAt: new Date(0), closedAt: new Date(1000), policySnapshot: {}, folderCollectionId: folderId } });
    await obs.collection.create({ data: { id: folderId, deviceId, name: 'Сессия №1', kind: 'system', systemKey: RECORDING_SESSION_SYSTEM_KEY } });
    // Постоянный id не столкнётся между seed(): ключ Collection — @@id([deviceId, id]), id уникален в пределах прибора,
    // а прибор у каждого seed() свой (случайный deviceId).
    await obs.collection.create({ data: { id: 'user-own', deviceId, name: 'набор человека', kind: 'user' } });
    await obs.sample.createMany({ data: [sampleRow(deviceId, folderId, 's1'), sampleRow(deviceId, folderId, 's2'), sampleRow(deviceId, 'user-own', 'u1')] });
    const victim = { id: sessionId, deviceId, folderCollectionId: folderId, folderEvictedAt: null };
    return { deviceId, sessionId, folderId, victim };
  }

  const fakeBlobs = () => {
    const calls: string[] = [];
    return { calls, removeWithProof: async (ref: string) => (calls.push(ref), { action: 'removed' as const, bytesFreed: 1 }) };
  };
  const evict = (lock: LockFolderSamples, victim: Awaited<ReturnType<typeof seed>>['victim'], blobs = fakeBlobs()) =>
    evictSessionFolder({ prisma: a as never, blobs: blobs as never, lock }, victim, { id: randomUUID() }, new Date());

  const pidOf = async (client: Pick<PrismaClient, '$queryRaw'>) => (await client.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;

  /** Ждёт, пока B стоит на замке, который держит A. Не «подождать N мс», а наблюдение; таймаут — только сетка. */
  async function waitUntilBlocked(bPid: number, aPid: number) {
    for (const deadline = Date.now() + WAIT_LIMIT_MS; Date.now() < deadline; await new Promise((r) => setTimeout(r, 25))) {
      const rows = await obs.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE pid = ${bPid}::int AND wait_event_type = 'Lock' AND ${aPid}::int = ANY(pg_blocking_pids(pid))`;
      if (rows.length > 0) return;
    }
    throw new Error(`B не встал в ожидание замка A за ${WAIT_LIMIT_MS} мс — вставка в папку прошла мимо замка`);
  }

  /** Табличные замки строк (`FOR UPDATE` → RowShareLock), которые держит A на «Collection» / «Sample». */
  const rowLockedTables = async (aPid: number) =>
    (await obs.$queryRaw<{ relname: string }[]>`SELECT c.relname::text AS relname FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
      WHERE l.pid = ${aPid}::int AND l.locktype = 'relation' AND l.mode = 'RowShareLock' AND c.relname IN ('Collection', 'Sample') ORDER BY 1`).map((r) => r.relname);

  /** Зуб (1): вставка во время сноса ждёт замок набора и после фиксации A отказывает по внешнему ключу. */
  async function insertDuringEviction(lock: LockFolderSamples) {
    const s = await seed();
    const bPid = await pidOf(b);
    let late: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
    const wrapped: LockFolderSamples = async (tx, deviceId, collectionId) => {
      const locked = await lock(tx, deviceId, collectionId);
      const aPid = await pidOf(tx);
      late = b.sample.create({ data: sampleRow(deviceId, collectionId, 'late') }).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
      await waitUntilBlocked(bPid, aPid);
      return locked;
    };
    try {
      expect(await evict(wrapped, s.victim)).toMatchObject({ result: 'evicted' });
    } finally {
      await late; // B не бросаем висеть ни на зелёном, ни на красном пути
    }
    const outcome = (await late)!;
    expect(outcome.ok).toBe(false);
    const err = (outcome as { error: { code?: string; message?: string } }).error;
    // Prisma переводит 23503 в P2003; сырой код оставлен вторым признаком — предмет один: нарушение внешнего ключа.
    expect(err.code === 'P2003' || /23503/u.test(String(err.message))).toBe(true);
    expect(await obs.sample.count({ where: { deviceId: s.deviceId, collectionId: s.folderId } })).toBe(0);
    expect(await obs.sample.count({ where: { deviceId: s.deviceId, title: 'late' } })).toBe(0);
    expect(await obs.collection.count({ where: { deviceId: s.deviceId, id: s.folderId } })).toBe(0);
    expect((await obs.recordingSession.findUnique({ where: { id: s.sessionId } }))?.folderEvictedAt).toBeInstanceOf(Date);
  }

  /**
   * Зуб (2): порядок замков. Транзакция A до порта не трогает ни одной таблицы, поэтому RowShareLock в `pg_locks`
   * после каждого оператора порта показывает, ЧТО он запер. После первого — «Collection» и ещё НЕ «Sample»,
   * после второго — оба. Переставь операторы — после первого окажется «Sample», и зуб покраснеет; убери замок
   * набора — тоже. Оператор перехватывается прокси над `tx`: боевой порт исполняется как есть.
   */
  async function lockOrder(lock: LockFolderSamples) {
    const s = await seed();
    const steps: string[][] = [];
    const wrapped: LockFolderSamples = async (tx, deviceId, collectionId) => {
      const aPid = await pidOf(tx);
      const spy = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop !== '$queryRaw') return Reflect.get(target, prop, receiver);
          return async (...args: Parameters<typeof tx.$queryRaw>) => {
            const out = await target.$queryRaw(...args);
            steps.push(await rowLockedTables(aPid));
            return out;
          };
        },
      });
      return lock(spy, deviceId, collectionId);
    };
    expect(await evict(wrapped, s.victim)).toMatchObject({ result: 'evicted' });
    expect(steps).toEqual([['Collection'], ['Collection', 'Sample']]);
  }

  it('(1) вставка в папку во время сноса ждёт замок набора, затем падает по внешнему ключу; папка снята целиком', async () => {
    await insertDuringEviction(lockFolderSamples);
  });

  it('(2) порядок замков на живой базе: сначала строка набора, потом строки проб', async () => {
    await lockOrder(lockFolderSamples);
  });

  it('(3) каскад не уносит лишнего: чужой набор и его проба целы, снято ровно по снимку', async () => {
    const s = await seed();
    const blobs = fakeBlobs();
    const before = await obs.sample.count({ where: { deviceId: s.deviceId } });
    expect(await evict(lockFolderSamples, s.victim, blobs)).toMatchObject({ result: 'evicted' });
    const row = await obs.sessionFolderEviction.findFirstOrThrow({ where: { victimSessionId: s.sessionId } });
    expect(before - (await obs.sample.count({ where: { deviceId: s.deviceId } }))).toBe((row.sampleIds as string[]).length);
    expect((row.sampleIds as string[]).length).toBe(2);
    expect(await obs.sample.findMany({ where: { deviceId: s.deviceId }, select: { title: true, collectionId: true } })).toEqual([{ title: 'u1', collectionId: 'user-own' }]);
    expect(await obs.collection.count({ where: { deviceId: s.deviceId, id: 'user-own', kind: 'user' } })).toBe(1);
    expect(blobs.calls.sort()).toEqual([`blob/${s.deviceId}/s1`, `blob/${s.deviceId}/s2`]);
  });

  it('(3b) проба, легшая в папку после снимка и до замка, — сверка отменяет снос; каскад её не уносит', async () => {
    const s = await seed();
    const wrapped: LockFolderSamples = async (tx, deviceId, collectionId) => {
      await obs.sample.create({ data: sampleRow(deviceId, collectionId, 'after-snapshot') }); // зафиксирована до замка
      return lockFolderSamples(tx, deviceId, collectionId);
    };
    expect(await evict(wrapped, s.victim)).toEqual({ result: 'snapshot_mismatch' });
    expect(await obs.sample.count({ where: { deviceId: s.deviceId, collectionId: s.folderId } })).toBe(3);
    expect(await obs.collection.count({ where: { deviceId: s.deviceId, id: s.folderId } })).toBe(1);
  });

  // Мутанты порта — красный виден в каждом прогоне, а не однажды руками: зубы обязаны отказать на сломанном замке.
  const withoutFolderLock: LockFolderSamples = (tx, deviceId, collectionId) =>
    tx.$queryRaw`SELECT "id"::text AS "id", "storageRef", "notes", "label"::text AS "label" FROM "Sample" WHERE "deviceId" = ${deviceId}::uuid AND "collectionId" = ${collectionId} ORDER BY "id" FOR UPDATE`;
  const swappedOrder: LockFolderSamples = async (tx, deviceId, collectionId) => {
    const rows = await withoutFolderLock(tx, deviceId, collectionId);
    await tx.$queryRaw`SELECT 1 FROM "Collection" WHERE "deviceId" = ${deviceId}::uuid AND "id" = ${collectionId} FOR UPDATE`;
    return rows;
  };

  it('мутант (a) «без замка набора»: зуб (1) краснеет — B не ждёт', async () => {
    await expect(insertDuringEviction(withoutFolderLock)).rejects.toThrow(/не встал в ожидание/u);
  });

  it('мутант (b) «порядок переставлен»: зуб (2) краснеет', async () => {
    await expect(lockOrder(swappedOrder)).rejects.toThrow();
  });
});
