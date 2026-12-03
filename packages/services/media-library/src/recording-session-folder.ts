/**
 * Папка сессии записи в библиотеке — одно правило на оба дома (recording-sessions c1, M4 К7).
 *
 * Сервер записей складывает отобранные пробы закрытой сессии в набор `kind = 'system'`,
 * `systemKey = 'recording-session'`. Для человека это НЕ «системный датасет»: это его записи,
 * и их можно вынести в свой набор. Сама папка — только для чтения как контейнер: не
 * переименовать, не удалить (ручной двери удаления нет — слово владельца), и положить в неё
 * ничего нельзя (сервер отказывает `recording_session_folder_internal_only`).
 */
import { isReadOnlyCollection } from './buffer-cleanup.js';
import { RECORDING_SESSION_SYSTEM_KEY } from './constants.js';
import type { Collection } from './types.js';

type CollectionRef = Pick<Collection, 'kind' | 'systemKey'> | null | undefined;

export const RECORDING_SESSION_FOLDER_LABEL = 'Папка сессии';
export const SYSTEM_DATASET_LABEL = 'системный датасет';

export function isRecordingSessionFolder(collection: CollectionRef): boolean {
  return collection?.kind === 'system' && collection.systemKey === RECORDING_SESSION_SYSTEM_KEY;
}

/**
 * Можно ли ВЫНОСИТЬ пробы из набора. Правило «только для чтения» (`isReadOnlyCollection`) не
 * ослаблено: папка сессии остаётся системной, исключение — ровно вынос её проб наружу.
 */
export function canMoveSamplesOut(collection: CollectionRef): boolean {
  if (!collection) return false;
  return !isReadOnlyCollection(collection) || isRecordingSessionFolder(collection);
}

/** Подпись-значок системного набора; `null` — набор не системный, значка нет. */
export function systemCollectionBadge(collection: CollectionRef): string | null {
  if (collection?.kind !== 'system') return null;
  return isRecordingSessionFolder(collection) ? RECORDING_SESSION_FOLDER_LABEL : SYSTEM_DATASET_LABEL;
}

const NAME_SEPARATOR = ' · ';

/**
 * Имя папки чеканит сервер: `Сессия №<seq> · <начало>–<конец> UTC · <N> из <M> · <id критерия>`
 * — с СЫРЫМ идентификатором в конце. Здесь хвост меняется на слова из словаря дома.
 * Незнакомый идентификатор или имя другой формы — без изменений.
 */
export function sessionFolderDisplayName(
  name: string,
  criteria: ReadonlyArray<{ readonly id: string; readonly label: string }>,
): string {
  const cut = name.lastIndexOf(NAME_SEPARATOR);
  if (cut < 0 || !name.startsWith('Сессия №')) return name;
  const head = name.slice(0, cut + NAME_SEPARATOR.length);
  const label = criteria.find((c) => c.id === name.slice(head.length))?.label;
  return label ? head + label : name;
}

/**
 * Имя набора для показа. Перевод хвоста — ТОЛЬКО у папки сессии: набор человека с именем
 * «Сессия №… · drone-likeness» назвал так человек, и показывается он как есть.
 */
export function collectionDisplayName(
  collection: Pick<Collection, 'name' | 'kind' | 'systemKey'>,
  criteria: ReadonlyArray<{ readonly id: string; readonly label: string }>,
): string {
  return isRecordingSessionFolder(collection)
    ? sessionFolderDisplayName(collection.name, criteria)
    : collection.name;
}
