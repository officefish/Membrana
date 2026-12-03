/**
 * Вытеснение папки сессии кольцом — ТОЛЬКО под боевым ключом (#2736 блок r1b, часть 2; M4 К5, К6, К8, К9).
 *
 * Порядок уборщика архива: снимок id и путей в строку `SessionFolderEviction` ДО удаления → ОДНА транзакция:
 * блокировка строк проб папки (`FOR UPDATE`), пометка судится на заблокированных строках ТЕМ ЖЕ `isPinnedByHuman`
 * (поздняя пометка между сверкой и удалением невозможна — строка под замком), сверка набора строк со снимком,
 * удаление проб с условием «ещё в этой папке», строки набора — со строгим признаком в условии, `folderEvictedAt`
 * → после фиксации файлы: только пути без единой оставшейся ссылки, `removeWithProof`, повторы `decideAfterAttempt`.
 * Строки раньше файлов: квота — строки. Долг по файлам сессию не держит. Вынесенная человеком проба в замок папки
 * не попадает и не удаляется; её файл бережёт проверка ссылок.
 */
import type { MediaSample } from '@membrana/media-library-service' with { 'resolution-mode': 'import' };

import type { BlobStorageService } from '../../../blob/blob-storage.service';
import type { Prisma, RecordingSession, RecordingSessionCloseJob, SessionFolderEviction } from '../../../prisma/client';
import type { PrismaService } from '../../../prisma/prisma.service';
import { decideAfterAttempt, type RetryPolicyPathOutcome } from '../../downgrade-archive/purge-retry-policy';
import { RECORDING_SESSION_SYSTEM_KEY } from '../close/buffer-full-close';
import { sessionFolderId } from '../folder/session-folder';

const loadCore = () => import('@membrana/media-library-service');

export interface LockedSample { id: string; storageRef: string; notes: string | null; label: string }
/**
 * Порт замка: единственное место с `FOR UPDATE`. На подставной памяти не исполняется — в зубах подменяется.
 * Замков два, порядок всегда один — набор, потом пробы. Замок строк проб не мешает ВСТАВКЕ новой пробы, а набор удаляется
 * каскадом: вставленная после замка проба не попала бы в сверку со снимком и ушла бы с набором. Вставка берёт на строке
 * набора `FOR KEY SHARE` и упирается в наш `FOR UPDATE`.
 */
export type LockFolderSamples = (tx: Prisma.TransactionClient, deviceId: string, collectionId: string) => Promise<LockedSample[]>;
export const lockFolderSamples: LockFolderSamples = async (tx, deviceId, collectionId) => {
  await tx.$queryRaw`SELECT 1 FROM "Collection" WHERE "deviceId" = ${deviceId}::uuid AND "id" = ${collectionId} FOR UPDATE`;
  return tx.$queryRaw<LockedSample[]>`SELECT "id"::text AS "id", "storageRef", "notes", "label"::text AS "label" FROM "Sample" WHERE "deviceId" = ${deviceId}::uuid AND "collectionId" = ${collectionId} ORDER BY "id" FOR UPDATE`;
};

export const EVICTION_SKIPPED_PINNED = 'skipped_pinned';
const OPEN = ['pending', 'retry'];
export interface EvictDeps { prisma: PrismaService; blobs: Pick<BlobStorageService, 'removeWithProof'>; lock: LockFolderSamples }
export type EvictVictim = Pick<RecordingSession, 'id' | 'deviceId' | 'folderCollectionId' | 'folderEvictedAt'>;
/** `evicted` — строки сняты (файлы — как вышло, `fileStatus`); остальное — жертва отменена, не удалено ничего. */
export type EvictResult = { result: 'evicted'; fileStatus: string } | { result: 'skipped_pinned' | 'snapshot_mismatch' | 'not_session_folder' };

export async function evictSessionFolder(deps: EvictDeps, victim: EvictVictim, closeJob: Pick<RecordingSessionCloseJob, 'id'>, now: Date): Promise<EvictResult> {
  const { prisma } = deps;
  const { deviceId } = victim;
  const collectionId = sessionFolderId(victim.id);
  // Связь сессии с набором не по адресу папки (набор человека) — не жертва: ни снимка, ни единой записи.
  if (victim.folderCollectionId !== collectionId) return { result: 'not_session_folder' };
  const inFolder = { deviceId, collectionId };
  let row = await prisma.sessionFolderEviction.findFirst({ where: { victimSessionId: victim.id, status: { in: OPEN } } });
  if (!victim.folderEvictedAt) {
    const snapshot = await prisma.sample.findMany({ where: inFolder, select: { id: true, storageRef: true }, orderBy: { id: 'asc' } });
    const data = { sampleIds: snapshot.map((s) => s.id), storageRefs: [...new Set(snapshot.map((s) => s.storageRef))], closeJobId: closeJob.id };
    // Снимок — ДО удаления; повтор после отменённой попытки снимок обновляет, вторую строку не заводит.
    row = row ? await prisma.sessionFolderEviction.update({ where: { id: row.id }, data }) : await prisma.sessionFolderEviction.create({ data: { ...data, deviceId, victimSessionId: victim.id, collectionId } });
    const { isPinnedByHuman } = await loadCore();
    const ids = row.sampleIds as string[];
    const verdict = await prisma.$transaction(async (tx) => {
      const locked = await deps.lock(tx, deviceId, collectionId);
      if (locked.some((s) => isPinnedByHuman({ notes: s.notes ?? undefined, label: s.label } as unknown as MediaSample))) return 'skipped_pinned' as const;
      if (locked.length !== ids.length || locked.some((s) => !ids.includes(s.id))) return 'snapshot_mismatch' as const;
      const gone = await tx.sample.deleteMany({ where: { ...inFolder, id: { in: ids } } });
      // Счёт сверяется со снимком; набор снимается только как папка сессии — иначе откат всего, что успели снять.
      if (gone.count !== ids.length) throw new Error('снято проб меньше, чем в снимке');
      const folder = await tx.collection.deleteMany({ where: { deviceId, id: collectionId, kind: 'system', systemKey: RECORDING_SESSION_SYSTEM_KEY } });
      if (folder.count !== 1) throw new Error('по адресу папки сессии лежит не папка сессии');
      await tx.recordingSession.updateMany({ where: { id: victim.id, folderEvictedAt: null }, data: { folderEvictedAt: now } });
      return 'evicted' as const;
    });
    if (verdict === 'skipped_pinned') await prisma.sessionFolderEviction.update({ where: { id: row.id }, data: { status: EVICTION_SKIPPED_PINNED } });
    if (verdict !== 'evicted') return { result: verdict };
  }
  return { result: 'evicted', fileStatus: row ? await removeEvictedFiles(deps, row, now) : 'succeeded' };
}

/** Файлы снятой папки: путь, на который ещё ссылается хоть одна проба, не трогается. Исход — в строку вытеснения. */
export async function removeEvictedFiles(deps: EvictDeps, row: Pick<SessionFolderEviction, 'id' | 'attempt' | 'storageRefs'>, now: Date): Promise<string> {
  const outcomes: Record<string, RetryPolicyPathOutcome | { action: 'still_referenced' }> = {};
  for (const ref of row.storageRefs as string[]) {
    if ((await deps.prisma.sample.count({ where: { storageRef: ref } })) > 0) outcomes[ref] = { action: 'still_referenced' };
    else outcomes[ref] = await deps.blobs.removeWithProof(ref).then(({ action, bytesFreed }) => ({ action, bytesFreed }), (e: unknown) => ({ action: 'failed' as const, error: e instanceof Error ? e.name : 'unknown' }));
  }
  const paths = Object.values(outcomes).filter((o): o is RetryPolicyPathOutcome => o.action !== 'still_referenced');
  const next = decideAfterAttempt(row, paths, now);
  await deps.prisma.sessionFolderEviction.update({ where: { id: row.id }, data: { status: next.status, attempt: next.attempt, nextAttemptAt: next.nextAttemptAt, outcomes: outcomes as Prisma.InputJsonValue } });
  return next.status;
}
