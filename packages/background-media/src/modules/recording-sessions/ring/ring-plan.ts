/**
 * План кольца сессий — чистые функции (#2736 блок r1b; M4 К3, К4, К6, К7). Ни базы, ни часов.
 *
 * Граница кольца одна — байты квоты библиотеки (`userStorage`): своего бюджета и счёта папок нет (слово владельца).
 * `need` — байты выбранных ∪ помеченных проб сессии, ЕЩЁ ЛЕЖАЩИХ В БУФЕРЕ: уже перенесённые сидят в `usedBytes`
 * и второй раз не считаются. Жертвы — только папки закрытых сессий прибора, прошедшие строгий признак; набор человека
 * жертвой не бывает. Папка с любой помеченной человеком пробой пропускается целиком; берётся следующая.
 */
import type { RecordingSession } from '../../../prisma/client';
import { isSessionFolderOf } from '../folder/session-folder';

/** Проба папки-жертвы; `pinned` — уже посчитанный `isPinnedByHuman` (второго предиката здесь нет). */
export interface RingSample { readonly sizeBytes: number; readonly pinned: boolean }
export interface RingCandidate {
  readonly session: Pick<RecordingSession, 'id' | 'deviceId' | 'closedAt' | 'folderCollectionId'>;
  /** Строка набора по адресу `folderCollectionId`; нет строки — не жертва. */
  readonly collection: { readonly id: string; readonly deviceId: string; readonly kind: string; readonly systemKey: string | null } | null;
  readonly samples: readonly RingSample[];
}
export interface RingInput {
  readonly currentSessionId: string;
  /** Выбранные и помеченные пробы закрываемой сессии (объединение считается здесь). */
  readonly wantedIds: readonly string[];
  /** Что из них сейчас лежит в буфере прибора. */
  readonly bufferSamples: readonly { readonly id: string; readonly sizeBytes: number }[];
  readonly quota: { readonly limitBytes: number; readonly usedBytes: number };
  readonly candidates: readonly RingCandidate[];
}
export interface RingTaken { victimSessionId: string; collectionId: string; sampleCount: number; bytes: number }
export interface RingSkipped { victimSessionId: string; collectionId: string; pinnedCount: number }
export interface RingPlan { need: number; free: number; freeAfter: number; satisfied: boolean; taken: RingTaken[]; skippedPinned: RingSkipped[] }

const sum = (rows: readonly { readonly sizeBytes: number }[]): number => rows.reduce((n, r) => n + r.sizeBytes, 0);

export function planRing(input: RingInput): RingPlan {
  const wanted = new Set(input.wantedIds);
  const inBuffer = new Map(input.bufferSamples.filter((s) => wanted.has(s.id)).map((s) => [s.id, s]));
  const need = sum([...inBuffer.values()]);
  // Счёт идёт по сырой разности (перебор квоты — отрицательная), наружу — не ниже нуля.
  let raw = input.quota.limitBytes - input.quota.usedBytes;
  // Пустой need помещается и при переборе квоты — это решение: помеченные идут сверх объёма, вытеснять ради нуля нечего.
  const fits = () => need <= Math.max(0, raw);
  const free = Math.max(0, raw);
  const victims = input.candidates
    .filter((c) => c.session.id !== input.currentSessionId && c.session.closedAt !== null && c.collection !== null)
    .filter((c) => c.collection!.id === c.session.folderCollectionId && isSessionFolderOf(c.collection!, c.session))
    .sort((a, b) => a.session.closedAt!.getTime() - b.session.closedAt!.getTime() || (a.session.id < b.session.id ? -1 : 1));
  const taken: RingTaken[] = [];
  const skippedPinned: RingSkipped[] = [];
  for (const v of victims) {
    if (fits()) break;
    const at = { victimSessionId: v.session.id, collectionId: v.collection!.id };
    const pinnedCount = v.samples.filter((s) => s.pinned).length;
    if (pinnedCount > 0) {
      skippedPinned.push({ ...at, pinnedCount });
      continue;
    }
    const bytes = sum(v.samples);
    taken.push({ ...at, sampleCount: v.samples.length, bytes });
    raw += bytes;
  }
  return { need, free, freeAfter: Math.max(0, raw), satisfied: fits(), taken, skippedPinned };
}

export const RING_OUTCOME_KEY = 'ring';
/** Счёт кольца для двери состояния: только числа и признак; адресов сессий, наборов и проб наружу нет. */
export function publicRing(outcomes: unknown) {
  const ring = (outcomes as { ring?: Record<string, unknown> } | null)?.[RING_OUTCOME_KEY];
  if (typeof ring !== 'object' || ring === null || !Array.isArray(ring.taken) || !Array.isArray(ring.skippedPinned)) return null;
  const count = (v: unknown) => (typeof v === 'number' ? v : 0);
  return { planned: ring.taken.length, skippedPinned: ring.skippedPinned.length, evicted: count(ring.evicted), deadLetter: count(ring.deadLetter), satisfied: ring.satisfied === true };
}

/** Фраза человеку о плане кольца в пробном режиме; плана нет — фразы нет. */
export function ringDryWords(ring: ReturnType<typeof publicRing>): string | null {
  if (!ring) return null;
  if (ring.planned === 0 && ring.skippedPinned === 0 && ring.satisfied) return 'Места в библиотеке для отобранных записей хватает: старые сессии удалять не пришлось бы.';
  const plan = `Чтобы освободить место в библиотеке, было бы удалено папок старых сессий: ${ring.planned}; пропущено из-за помеченных записей: ${ring.skippedPinned}.`;
  return ring.satisfied ? plan : `${plan} Места в библиотеке не хватило бы даже после этого.`;
}
