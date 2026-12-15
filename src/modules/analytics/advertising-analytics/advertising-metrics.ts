import {
  aggregateMeta,
  buildMetric,
  dailyMetricSeries,
  dayKeys,
  type MetaMetricRow,
  type Metric,
  type MetaMetrics,
  type MetricSeries,
} from '../../analytics-core/index.js';

type Period = { dates: string[]; byDay: Map<string, MetaMetrics> };

/** Daily Meta metrics for one currency, for the selected range and the previous period. */
export function advertisingPeriods(
  rows: Array<MetaMetricRow & { date: Date }>,
  windows: { current: { fromDate: string; toDate: string }; comparison: { fromDate: string; toDate: string } },
): { current: Period; previous: Period } {
  const byDate = new Map<string, Array<MetaMetricRow & { date: Date }>>();
  for (const row of rows) {
    const key = row.date.toISOString().slice(0, 10);
    byDate.set(key, [...(byDate.get(key) ?? []), row]);
  }
  const period = (window: { fromDate: string; toDate: string }): Period => {
    const dates = dayKeys(window.fromDate, window.toDate);
    return { dates, byDay: new Map(dates.map((date) => [date, aggregateMeta(byDate.get(date) ?? [])])) };
  };
  return { current: period(windows.current), previous: period(windows.comparison) };
}


/**
 * Ads metrics in the shared metric shape (AHM-315), one block per ad-account currency.
 *
 * - A previous period with no provider rows is null, never 0.
 * - A field the platform does not report (purchases, purchase value, and what is derived from them) is null with
 *   the state UNKNOWN, so a screen shows "Not reported by this platform" instead of 0.
 */
export function buildAdvertisingMetrics(
  current: MetaMetrics,
  comparison: MetaMetrics,
  periods?: { current: Period; previous: Period } | null,
): Record<string, Metric> {
  const previousKnown = comparison.sourceRows > 0;
  const metric = (
    pick: (value: MetaMetrics) => number | null,
    goodWhen: 'up' | 'down',
  ) => {
    const series: MetricSeries | null = periods
      ? dailyMetricSeries(periods.current, periods.previous, (day) => (day.sourceRows > 0 ? pick(day) : null))
      : null;
    return buildMetric({
      value: current.sourceRows > 0 ? pick(current) : null,
      previous: previousKnown ? pick(comparison) : null,
      goodWhen,
      series,
      sources: ['META'],
    });
  };

  return {
    spend: metric((value) => value.spend, 'down'),
    impressions: metric((value) => value.impressions, 'up'),
    clicks: metric((value) => value.clicks, 'up'),
    purchases: metric((value) => value.purchases, 'up'),
    purchaseValue: metric((value) => value.purchaseValue, 'up'),
    providerRoas: metric((value) => value.providerRoas, 'up'),
    costPerPurchase: metric((value) => value.cpa, 'down'),
    clickRate: metric((value) => value.ctr, 'up'),
    costPerClick: metric((value) => value.cpc, 'down'),
    cpm: metric((value) => value.cpm, 'down'),
  };
}
