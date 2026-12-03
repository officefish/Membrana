/**
 * Папка сессии записи (#2736 блок r1a; M4 К1, К2, К8).
 *
 * Папка — набор прибора `kind = 'system'`, `systemKey = 'recording-session'`, одна на сессию, с адресом
 * `session-<id сессии>`: адрес выводится из сессии, поэтому повтор после сбоя вторую папку не заводит.
 * Признак «это папка ЭТОЙ сессии» — строгий и читает только адрес, прибор, `kind` и `systemKey`; ИМЯ НЕ ЧИТАЕТ
 * НИКТО — оно подпись человеку. Строка с тем же адресом, но чужим `kind`/`systemKey` — конфликт: отказ, не перезапись.
 * В сухом ходе папка не создаётся вовсе (К1): создание зовёт только исполнитель фазы `folder` под боевым ключом.
 */
import type { RecordingSession, RecordingSessionCloseJob } from '../../../prisma/client';
import type { PrismaService } from '../../../prisma/prisma.service';
import { RECORDING_SESSION_SYSTEM_KEY, isRecordingSessionFolder } from '../close/buffer-full-close';

export const SESSION_FOLDER_ID_PREFIX = 'session-';
/** Адрес папки сессии в наборах прибора (ключ набора — `(deviceId, id)`). Наборы человека получают случайный UUID без приставки. */
export const sessionFolderId = (sessionId: string): string => `${SESSION_FOLDER_ID_PREFIX}${sessionId}`;

type FolderRow = { readonly id: string; readonly deviceId: string; readonly kind: string; readonly systemKey: string | null };

/** Строгий признак (К2): набор — папка именно этой сессии этого прибора. Имя в признак не входит. */
export const isSessionFolderOf = (collection: FolderRow, session: Pick<RecordingSession, 'id' | 'deviceId'>): boolean =>
  isRecordingSessionFolder(collection) && collection.id === sessionFolderId(session.id) && collection.deviceId === session.deviceId;

export type SessionFolderConflict = 'foreign_collection' | 'foreign_link';
/** Адрес папки занят чужой строкой либо сессия уже связана с другим набором. Текста с путями не несёт. */
export class SessionFolderConflictError extends Error {
  constructor(readonly reason: SessionFolderConflict) {
    super(`адрес папки сессии занят: ${reason}`);
    this.name = 'SessionFolderConflictError';
  }
}

/** `2026-12-02 08:00` — из ISO-строки, всегда UTC, без локали. */
const minuteOf = (at: Date): string => at.toISOString().slice(0, 16).replace('T', ' ');
const countOf = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);

export type FolderNameSession = Pick<RecordingSession, 'seq' | 'startedAt' | 'closedAt' | 'policySnapshot'>;

/**
 * Подпись папки (К1, Т7): `Сессия №<seq> · <начало>–<конец> UTC · <N> из <M> · <критерий>`.
 * Счёт — из `outcomes` задания, записанных фазой выборки: N = `selected + pinned`, M = `selected + pinned + remainder`
 * (всё, за что отвечало закрытие). Счёт не читается — `? из ?`, а не выдуманные числа. Конец того же дня — только время.
 */
export function sessionFolderName(session: FolderNameSession, job: Pick<RecordingSessionCloseJob, 'outcomes'>): string {
  const outcomes = (job.outcomes ?? {}) as Record<string, unknown>;
  const [selected, pinned, remainder] = [countOf(outcomes.selected), countOf(outcomes.pinned), countOf(outcomes.remainder)];
  const counts = selected === null || pinned === null || remainder === null ? '? из ?' : `${selected + pinned} из ${selected + pinned + remainder}`;
  const [from, to] = [minuteOf(session.startedAt), session.closedAt ? minuteOf(session.closedAt) : '…'];
  const span = `${from}–${to.slice(0, 10) === from.slice(0, 10) ? to.slice(11) : to} UTC`;
  const criterion = (session.policySnapshot as { criterion?: unknown } | null)?.criterion;
  return [`Сессия №${session.seq}`, span, counts, typeof criterion === 'string' && criterion ? criterion : '?'].join(' · ');
}

export type FolderSession = FolderNameSession & Pick<RecordingSession, 'id' | 'deviceId'>;

/**
 * Идемпотентное создание папки и связи `RecordingSession.folderCollectionId` — ОДНОЙ транзакцией.
 * «Уже создана» = строка ровно с этим адресом, проходящая строгий признак: второй строки нет, недостающая связь
 * дописывается (сбой между двумя шагами лечит повтор). Чужая строка по этому адресу и чужая связь — отказ.
 */
export async function ensureSessionFolder(prisma: Pick<PrismaService, '$transaction'>, session: FolderSession, job: Pick<RecordingSessionCloseJob, 'outcomes'>): Promise<{ collectionId: string; created: boolean }> {
  const { deviceId } = session;
  const id = sessionFolderId(session.id);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.collection.findUnique({ where: { deviceId_id: { deviceId, id } } });
    if (existing && !isSessionFolderOf(existing, session)) throw new SessionFolderConflictError('foreign_collection');
    if (!existing) await tx.collection.create({ data: { id, deviceId, name: sessionFolderName(session, job), kind: 'system', systemKey: RECORDING_SESSION_SYSTEM_KEY } });
    // Связь пишется только в пустое место; уже стоящая своя — no-op, чужая — отказ (и откат созданной строки).
    await tx.recordingSession.updateMany({ where: { id: session.id, folderCollectionId: null }, data: { folderCollectionId: id } });
    const linked = await tx.recordingSession.findUnique({ where: { id: session.id }, select: { folderCollectionId: true } });
    if (linked?.folderCollectionId !== id) throw new SessionFolderConflictError('foreign_link');
    return { collectionId: id, created: !existing };
  });
}
