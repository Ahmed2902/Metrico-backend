import { alignSeries, buildMetric, type Metric, type MetricGoodWhen, type MetricState } from '../analytics-core/index.js';
import type { Line, Statement } from './money-statement.js';

/** The Money lines a card can show, with which direction is good (AHM-315). */
const LINES: Array<{ key: string; goodWhen: MetricGoodWhen; pick: (s: Statement) => Line; shareOfRevenue: boolean }> = [
  { key: 'grossSales', goodWhen: 'up', pick: (s) => s.revenue.grossSales, shareOfRevenue: false },
  { key: 'refunds', goodWhen: 'down', pick: (s) => s.revenue.refunds, shareOfRevenue: true },
  { key: 'netRevenue', goodWhen: 'up', pick: (s) => s.revenue.netRevenue, shareOfRevenue: false },
  { key: 'cogs', goodWhen: 'down', pick: (s) => s.costs.cogs, shareOfRevenue: true },
  { key: 'shippingCost', goodWhen: 'down', pick: (s) => s.costs.shippingCost, shareOfRevenue: true },
  { key: 'paymentFees', goodWhen: 'down', pick: (s) => s.costs.paymentFees, shareOfRevenue: true },
  { key: 'adSpend', goodWhen: 'down', pick: (s) => s.adSpend, shareOfRevenue: true },
  { key: 'contributionAfterAds', goodWhen: 'up', pick: (s) => s.contributionAfterAds, shareOfRevenue: true },
  { key: 'netProfit', goodWhen: 'up', pick: (s) => s.netProfit, shareOfRevenue: true },
];

type Day = { from: string; statement: Statement };

/**
 * Every Money line in the one metric shape: value, previous period, change, daily series with the previous period
 * aligned by day, share of net revenue and sources. Built from the statements the Money read already computed, so no
 * new calculation. `previous` is null when the comparison was not asked for.
 *
 * `revenueState` is the state of the revenue lines (gross sales, refunds, net revenue): courier-confirmed only when every
 * counted order was confirmed by the courier, otherwise assumed (REV-02). Cost lines are measured.
 */
export function buildMoneyMetrics(input: {
  current: { total: Statement; days: Day[] };
  /** `hasData` is false when the previous period had no orders: its values are then null, not 0. */
  previous: { total: Statement; days: Day[]; hasData: boolean } | null;
  revenueState?: Extract<MetricState, 'COURIER_CONFIRMED' | 'ASSUMED'> | null;
}): Record<string, Metric> {
  const { current, previous } = input;
  const dates = current.days.map((d) => d.from);
  const previousDates = previous?.days.map((d) => d.from) ?? null;
  const revenue = current.total.revenue.netRevenue.amount;
  return Object.fromEntries(
    LINES.map(({ key, goodWhen, pick, shareOfRevenue }) => {
      const line = pick(current.total);
      const before = previous?.hasData ? pick(previous.total) : null;
      const series = alignSeries({
        dates,
        values: new Map(current.days.map((d) => [d.from, pick(d.statement).amount])),
        previousDates,
        previousValues: previous?.hasData ? new Map(previous.days.map((d) => [d.from, pick(d.statement).amount])) : null,
      });
      const revenueLine = key === 'grossSales' || key === 'netRevenue' || key === 'refunds';
      return [
        key,
        buildMetric({
          value: line.amount,
          knownValue: line.knownAmount,
          state: revenueLine && input.revenueState ? input.revenueState : 'MEASURED',
          previous: before?.amount ?? null,
          goodWhen,
          series,
          shareOf: shareOfRevenue ? revenue : null,
          sources: line.sources,
          coverage: line.coverage,
        }),
      ];
    }),
  );
}
