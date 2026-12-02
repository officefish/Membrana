/**
 * Общий порядок выборки по критерию (#2736 блок m2a) — ядро, вынесенное из понижения тарифа.
 *
 * Понижение тарифа и закрытие сессии записи ранжируют пробы ОДНИМ замером и ОДНИМ порядком.
 * Здесь нет ни базы, ни чтения звука: вход — пробы с уже готовым замером, выход — ранги либо
 * явный отказ замера. Отбор chart-list приходит зависимостью, как сервис получает свои handlers.
 *
 * ПОРЯДОК — АДАПТЕР, НЕ ЧЕТВЁРТАЯ ПРАВДА. `selectChartList` режет top-K из закрытого списка
 * объёмов (≤ 200), а нужен ПОЛНЫЙ порядок, поэтому он собирается раундами по 200. Для
 * `loudness-over-floor` и `drone-likeness` раунды — срезы одной глобальной сортировки. Для
 * `spectral-variety` итог — РАУНДОВЫЙ отсев: похожие на лидеров раунда вытесняются в следующий
 * раунд и встают ниже всех его лидеров; это не один глобальный dedupe и его не обещает.
 *
 * ДЕТЕРМИНИЗМ. Вход сортируется по `sampleId` до раундов; сортировки ядра устойчивы, поэтому при
 * уникальных адресах равные по мере встают по адресу, и порядок подачи не влияет. Отдельного
 * добивающего сравнения нет: связку, которую оно бы разрешило иначе, построить нельзя.
 */
import type {
  ChartListCandidate,
  ChartListCriterion,
  ChartListSelection,
  MeasuredCandidate,
  MeasureRefusal,
  MeasureRefusalReason,
} from '@membrana/plugin-handlers' with { 'resolution-mode': 'import' };

/** Объём одного раунда сборки порядка — наибольший из закрытого списка витрины. */
const ORDER_ROUND = 200;

/** Проба на входе порядка. `measurement: null` — замер её пропустил (не раскодировалась). */
export interface RankCandidate {
  readonly sampleId: string;
  /** Момент записи, epoch ms. */
  readonly createdAt: number;
  readonly measurement: MeasuredCandidate | null;
}

/** Набор после замера: пробы с их замерами либо отказ измерителя на весь набор. */
export interface MeasuredSet {
  readonly candidates: readonly RankCandidate[];
  readonly refusal: MeasureRefusal | null;
}

export interface RankedOrderDeps {
  readonly selectChartList: (
    candidates: readonly ChartListCandidate[],
    criterion: ChartListCriterion,
    volume: number,
  ) => Pick<ChartListSelection, 'picks' | 'refusal'>;
}

export type OrderResult =
  | {
      readonly kind: 'ordered';
      /** Ранг с нуля. Пропущенных замером здесь НЕТ — их ранг читается как `null`. */
      readonly ranks: ReadonlyMap<string, number>;
      /** Замер пропустил: замера нет вовсе, в `ranks` отсутствуют. `ranks.size + measureSkipped = candidates.length`. */
      readonly measureSkipped: number;
      /** Измерены, но раунды отбора их не упорядочили: ЕСТЬ в `ranks`, в хвосте по адресу (#2629). `roundsUnordered ≤ ranks.size`. */
      readonly roundsUnordered: number;
    }
  | {
      /** Измеритель отказал на весь набор — потребитель не гадает по пустой карте. */
      readonly kind: 'measure-refused';
      readonly reason: MeasureRefusalReason;
      readonly detail: string;
    };

/**
 * Соединить строки набора с исходом замера. `outcome: null` — замер не звался (набор пуст).
 * Дубль адреса — ошибка данных и отказ здесь: молча он сдвинул бы ранги и сломал инварианты счёта.
 */
export function measuredSetOf(
  rows: readonly { readonly sampleId: string; readonly createdAt: number }[],
  outcome: { readonly candidates: readonly MeasuredCandidate[]; readonly refusal: MeasureRefusal | null } | null,
): MeasuredSet {
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.sampleId)) throw new Error(`measuredSetOf: дубль sampleId «${r.sampleId}» — порядок по набору с повтором адреса не строится`);
    seen.add(r.sampleId);
  }
  const byId = new Map((outcome?.candidates ?? []).map((m) => [m.sampleId, m] as const));
  return {
    candidates: rows.map((r) => ({ sampleId: r.sampleId, createdAt: r.createdAt, measurement: byId.get(r.sampleId) ?? null })),
    refusal: outcome?.refusal ?? null,
  };
}

/** Полный порядок измеренных раундами отбора; `tail` — кого отбор не упорядочил (хвост по адресу). */
export function rankByRounds(
  deps: RankedOrderDeps,
  candidates: readonly ChartListCandidate[],
  criterion: ChartListCriterion,
): { readonly ranks: ReadonlyMap<string, number>; readonly tail: number } {
  const ranks = new Map<string, number>();
  let remaining = [...candidates].sort((a, b) => (a.sampleId < b.sampleId ? -1 : a.sampleId > b.sampleId ? 1 : 0));
  while (remaining.length > 0) {
    const selection = deps.selectChartList(remaining, criterion, ORDER_ROUND);
    if (selection.refusal || selection.picks.length === 0) break;
    for (const pick of selection.picks) ranks.set(pick.sampleId, ranks.size);
    const taken = new Set(selection.picks.map((p) => p.sampleId));
    remaining = remaining.filter((c) => !taken.has(c.sampleId));
  }
  // Остаток возможен только при отказе ядра; порядок — стабильный, по адресу, в хвосте.
  for (const c of remaining) ranks.set(c.sampleId, ranks.size);
  return { ranks, tail: remaining.length };
}

/** Порядок набора по критерию: ранги измеренных либо явный отказ замера. Базы и звука не знает. */
export function buildRankedOrder(measured: MeasuredSet, criterion: ChartListCriterion, deps: RankedOrderDeps): OrderResult {
  if (measured.refusal) {
    return { kind: 'measure-refused', reason: measured.refusal.reason, detail: measured.refusal.detail };
  }
  const asChartList: ChartListCandidate[] = [];
  for (const { createdAt, measurement: m } of measured.candidates) {
    if (m === null) continue;
    asChartList.push({
      entryId: m.sampleId,
      sampleId: m.sampleId,
      at: createdAt,
      deltaDb: m.deltaDb,
      peakDb: m.peakDb,
      flatness: m.flatness,
      structure: m.structure,
      durationSec: m.durationSec,
      features: m.features,
    });
  }
  const { ranks, tail } = rankByRounds(deps, asChartList, criterion);
  return { kind: 'ordered', ranks, measureSkipped: measured.candidates.length - asChartList.length, roundsUnordered: tail };
}
