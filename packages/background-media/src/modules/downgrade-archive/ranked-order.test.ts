/**
 * Зубы общего порядка выборки (#2736 блок m2a). Отбор — НАСТОЯЩИЙ `selectChartList`: порядок
 * закрепляется таким, каким его видит понижение тарифа, а не таким, каким его нарисовал макет.
 * Дверь понижения на отказах замера держат прежние зубы `downgrade-archive.service.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ChartListCriterion, MeasuredCandidate, MeasureRefusalReason } from '@membrana/plugin-handlers';

import { buildRankedOrder, measuredSetOf, type OrderResult, type RankCandidate } from './ranked-order';

const CRITERIA: readonly ChartListCriterion[] = ['loudness-over-floor', 'spectral-variety', 'drone-likeness'];
const handlers = await import('@membrana/plugin-handlers');

const shape = (centroidHz: number, zeroCrossingRate: number, flux: number, flatness = 0.1) =>
  ({ centroidHz, rolloffHz: centroidHz * 4, flatness, zeroCrossingRate, flux });
const m = (sampleId: string, deltaDb: number, features = shape(1000, 0.05, 0.2), durationSec = 1): MeasuredCandidate =>
  ({ sampleId, deltaDb, peakDb: -10, flatness: features.flatness, structure: 'tonal', durationSec, features });
const cand = (measurement: MeasuredCandidate, createdAt = 0): RankCandidate => ({ sampleId: measurement.sampleId, createdAt, measurement });
const skipped = (sampleId: string): RankCandidate => ({ sampleId, createdAt: 0, measurement: null });

const order = (candidates: readonly RankCandidate[], criterion: ChartListCriterion): Extract<OrderResult, { kind: 'ordered' }> => {
  const out = buildRankedOrder({ candidates, refusal: null }, criterion, handlers);
  if (out.kind !== 'ordered') throw new Error(out.reason);
  return out;
};
const idsByRank = (ranks: ReadonlyMap<string, number>): string[] => [...ranks.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);

/** Детерминированная перетасовка: порядок подачи не должен значить ничего. */
const shuffled = <T,>(xs: readonly T[], seed: number): T[] => {
  const out = [...xs];
  let s = seed;
  for (let i = out.length - 1; i > 0; i -= 1) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

describe('buildRankedOrder — порядок не зависит от порядка подачи', () => {
  // 230 проб: больше раунда, с повторами меры (связки) и кластером одинаковых форм.
  const set = Array.from({ length: 230 }, (_, i) => {
    const id = `s${String(i).padStart(3, '0')}`;
    return i < 12
      ? cand(m(id, 40), i)
      : cand(m(id, (i * 7) % 23, shape(300 + i * 41, (i % 10) / 10, (i % 5) / 5, ((i * 13) % 50) / 100), 1 + (i % 7)), i);
  });

  it.each(CRITERIA)('%s: перестановки входа дают те же ранги', (criterion) => {
    const base = order(set, criterion);
    expect(base.ranks.size).toBe(230);
    expect(new Set(base.ranks.values()).size).toBe(230);
    for (const seed of [1, 7, 42]) {
      expect(idsByRank(order(shuffled(set, seed), criterion).ranks)).toEqual(idsByRank(base.ranks));
    }
    expect(idsByRank(order([...set].reverse(), criterion).ranks)).toEqual(idsByRank(base.ranks));
  });

  it.each(CRITERIA)('%s: полная связка по мере встаёт по адресу — добивающее сравнение не нужно', (criterion) => {
    // Разные формы (отсеву некого вытеснять), одинаковая мера критерия: устойчивая сортировка
    // ядра сохраняет предварительный порядок по адресу при любом порядке подачи.
    const tie = ['d', 'a', 'c', 'b', 'e'].map((id, i) => cand(m(id, 30, shape(500 + i * 900, i / 5, i / 5)), 100 - i));
    for (const input of [tie, [...tie].reverse(), shuffled(tie, 3)]) {
      const out = order(input, criterion);
      if (criterion !== 'spectral-variety') expect(idsByRank(out.ranks)).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect(idsByRank(out.ranks)).toEqual(idsByRank(order(tie, criterion).ranks));
    }
  });
});

describe('buildRankedOrder — отказ замера как явный вид', () => {
  const REASONS: readonly MeasureRefusalReason[] = ['empty-set', 'floor-not-measured', 'nothing-decodable'];

  it.each(REASONS)('%s → measure-refused с той же причиной, отбор не зовётся', (reason) => {
    const selectChartList = vi.fn(handlers.selectChartList);
    const set = measuredSetOf([{ sampleId: 'a', createdAt: 1 }], { candidates: [], refusal: { reason, detail: `подробность ${reason}` } });
    expect(buildRankedOrder(set, 'loudness-over-floor', { selectChartList })).toEqual({
      kind: 'measure-refused', reason, detail: `подробность ${reason}`,
    });
    expect(selectChartList).not.toHaveBeenCalled();
  });

  it('пустой набор без отказа — ordered с пустой картой, а не отказ', () => {
    expect(buildRankedOrder(measuredSetOf([], null), 'loudness-over-floor', handlers)).toEqual({
      kind: 'ordered', ranks: new Map(), unranked: 0, tailByAddress: 0,
    });
  });
});

describe('buildRankedOrder — пропущенные замером и хвост отбора', () => {
  it('смесь: пропущенных нет в ranks, unranked равен их числу; момент записи едет в отбор', () => {
    const selectChartList = vi.fn(handlers.selectChartList);
    const rows = ['q-2', 'l-1', 'q-1', 'l-3', 'l-2'].map((sampleId, i) => ({ sampleId, createdAt: 1000 + i }));
    const set = measuredSetOf(rows, { candidates: [m('l-2', 20), m('l-1', 10), m('l-3', 30)], refusal: null });
    const out = buildRankedOrder(set, 'loudness-over-floor', { selectChartList });
    if (out.kind !== 'ordered') throw new Error(out.reason);
    expect(idsByRank(out.ranks)).toEqual(['l-3', 'l-2', 'l-1']);
    expect(out.unranked).toBe(2);
    expect(out.tailByAddress).toBe(0);
    expect(out.ranks.has('q-1') || out.ranks.has('q-2')).toBe(false);
    expect(selectChartList.mock.calls[0]![0].map((c) => [c.sampleId, c.entryId, c.at])).toEqual([
      ['l-1', 'l-1', 1001], ['l-2', 'l-2', 1004], ['l-3', 'l-3', 1003],
    ]);
  });

  it('отбор отказал посреди раундов — остаток в хвосте по адресу, счёт отдельно от unranked (#2629)', () => {
    let calls = 0;
    const selectChartList: typeof handlers.selectChartList = (...args) => {
      const real = handlers.selectChartList(...args);
      calls += 1;
      return { ...real, picks: calls === 1 ? real.picks.slice(0, 1) : [] };
    };
    const out = buildRankedOrder(
      { candidates: [cand(m('c', 5)), cand(m('a', 1)), skipped('z'), cand(m('b', 9))], refusal: null },
      'loudness-over-floor',
      { selectChartList },
    );
    expect(out).toEqual({ kind: 'ordered', ranks: new Map([['b', 0], ['a', 1], ['c', 2]]), unranked: 1, tailByAddress: 2 });
  });
});

describe('buildRankedOrder — spectral-variety: раундовый отсев закреплён как есть', () => {
  it('копии лидера уходят в следующие раунды и встают ниже ВСЕХ лидеров раунда, а не по громкости', () => {
    const A = shape(1000, 0.05, 0.2);
    const set = [
      cand(m('a1', 50, A)), cand(m('a2', 49, A)), cand(m('a3', 48, A)),
      cand(m('b', 40, shape(6000, 0.6, 0.9))), cand(m('c', 30, shape(3000, 0.9, 0.1), 5)),
    ];
    // Раунд 1: a1 вытесняет a2 и a3, остаются лидеры a1, b, c. Раунд 2: a2 вытесняет a3. Раунд 3: a3.
    expect(idsByRank(order(set, 'spectral-variety').ranks)).toEqual(['a1', 'b', 'c', 'a2', 'a3']);
    expect(idsByRank(order(shuffled(set, 5), 'spectral-variety').ranks)).toEqual(['a1', 'b', 'c', 'a2', 'a3']);
    // Тот же набор по громкости — другой порядок: отсев действительно работал.
    expect(idsByRank(order(set, 'loudness-over-floor').ranks)).toEqual(['a1', 'a2', 'a3', 'b', 'c']);
  });
});
