/**
 * План закрытия сессии записи — чистые функции (#2736 блок m2; M3 П3, П5, П14). Ни базы, ни звука, ни часов.
 *
 * Буфер целиком принадлежит сессиям (слово владельца «а»). Окно сессии k: `нижняя граница < createdAt ≤ closedAt`;
 * нижняя граница — `closedAt` предыдущей сессии, у первой — её `startedAt` (= `sessionEnabledAt`). Помеченные берутся
 * по ВСЕМУ буферу до `closedAt` (и записанные до включения сессий) и идут сверх объёма. Остаток — всё до `closedAt`,
 * что не выбрано и не помечено; у первой сессии в него попадают и записи до включения (А1). Записи паузы
 * (`createdAt > closedAt`) не смотрятся вовсе — они принадлежат следующей сессии. Если после закрытия предыдущей сессии
 * сессии выключали и включили снова, граница — отметка включения: записи «при выключенных» идут в остаток, как записи
 * до первого включения, помеченные — в помеченные (слово владельца 03.12).
 */
import type { OrderResult } from '../../downgrade-archive/ranked-order';

export const SELECTION_MODES = ['measured', 'unmeasured'] as const;
export type SelectionMode = (typeof SELECTION_MODES)[number];

/** Строка буфера для плана; `pinned` — уже посчитанный `isPinnedByHuman` (второго предиката здесь нет). */
export interface BufferRow { readonly id: string; readonly createdAt: Date; readonly storageRef: string; readonly pinned: boolean }
/** Строка снимка остатка: адрес строки и путь файла (удаление П5 сверяет строку, файл снимает `removeWithProof`). */
export interface RemainderRef { readonly id: string; readonly storageRef: string }

/**
 * Нижняя граница окна: у первой сессии — `startedAt`; иначе позднейшее из `closedAt` предыдущей и отметки включения.
 * Отметка позже своего `startedAt` — это включение ПОСЛЕ этой сессии, окно она не двигает.
 */
export function sessionLowerBound(previousClosedAt: Date | null | undefined, sessionEnabledAt: Date | null | undefined, startedAt: Date): Date {
  if (!previousClosedAt) return startedAt;
  const enabled = sessionEnabledAt && sessionEnabledAt.getTime() <= startedAt.getTime() ? sessionEnabledAt : null;
  return enabled && enabled.getTime() > previousClosedAt.getTime() ? enabled : previousClosedAt;
}

export function splitSessionBuffer(rows: readonly BufferRow[], window: { readonly lowerBound: Date; readonly closedAt: Date }) {
  const [lower, upper] = [window.lowerBound.getTime(), window.closedAt.getTime()];
  const scope = rows.filter((r) => r.createdAt.getTime() <= upper);
  return {
    scope, // всё, за что отвечает это закрытие: `createdAt ≤ closedAt`
    pinned: scope.filter((r) => r.pinned),
    // Кандидаты порядка: непомеченные строго внутри окна.
    candidates: scope.filter((r) => !r.pinned && r.createdAt.getTime() > lower),
  };
}

/**
 * Выборка: по порядку — первые `limit` по рангу (пропущенные замером ранга не имеют и не выбираются);
 * при отказе замера целиком — последние `limit` по `createdAt`, режим «выборка без замера» (слово владельца 5).
 */
export function pickSelection(candidates: readonly BufferRow[], order: OrderResult, limit: number): { selectedIds: string[]; selectionMode: SelectionMode } {
  const take = (rows: readonly BufferRow[]) => rows.slice(0, Math.max(0, Math.floor(limit))).map((r) => r.id);
  if (order.kind === 'measure-refused') {
    const latest = [...candidates].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : 1));
    return { selectedIds: take(latest), selectionMode: 'unmeasured' };
  }
  const rank = (r: BufferRow) => order.ranks.get(r.id)!;
  return { selectedIds: take(candidates.filter((r) => order.ranks.has(r.id)).sort((a, b) => rank(a) - rank(b))), selectionMode: 'measured' };
}

/** Снимок остатка: всё из `scope`, что не выбрано и не помечено. */
export function remainderOf(scope: readonly BufferRow[], selectedIds: readonly string[]): RemainderRef[] {
  const taken = new Set(selectedIds);
  return scope.filter((r) => !r.pinned && !taken.has(r.id)).map((r) => ({ id: r.id, storageRef: r.storageRef }));
}
