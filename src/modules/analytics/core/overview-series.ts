import { storeDate } from '../../../lib/store-dates.js';
import type { AnalyticsWindows } from '../../../lib/store-dates.js';
import {
  aggregateMeta,
  aggregateOrders,
  dailyMetricSeries,
  dayKeys,
  orderDate,
  type AnalyticsRepository,
  type MetricSeries,
} from '../../analytics-core/index.js';
import type { AdvertisingAnalyticsRepository } from '../advertising-analytics/advertising-analytics.repository.js';

type StoreContext = NonNullable<Awaited<ReturnType<AnalyticsRepository['getStoreContext']>>>;

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = groups.get(k) ?? [];
    list.push(row);
    groups.set(k, list);
  }
  return groups;
}

/**
 * Daily series for the Home metrics (AHM-315): the selected range and the previous period, lined up by day.
 * Contribution after ads has no daily series because product costs are not split per day, so it is left out.
 */
export async function readOverviewSeries(
  repository: Pick<AnalyticsRepository, 'getOrders'>,
  advertising: Pick<AdvertisingAnalyticsRepository, 'getMetaRows'>,
  store: StoreContext,
  windows: AnalyticsWindows,
  /** Spend by day over every connected platform. Without it, Meta alone. */
  spendByDay?: ReadonlyMap<string, number | null>,
): Promise<Record<string, MetricSeries>> {
  const [orders, metaRows] = await Promise.all([
    repository.getOrders(store.id, windows.comparison.instantFrom, windows.current.instantTo),
    spendByDay
      ? Promise.resolve([])
      : advertising.getMetaRows(
          store.id,
          store.metaConnection?.selectedAdAccountIds ?? [],
          windows.comparison.metaFrom,
          windows.current.metaTo,
        ),
  ]);

  const zone = store.ianaTimezone;
  const ordersByDay = groupBy(orders, (row) => storeDate(orderDate(row), zone));
  const adsByDay = groupBy(
    metaRows.filter((row) => row.accountCurrency === store.currencyCode),
    (row) => row.date.toISOString().slice(0, 10),
  );

  const period = (window: { fromDate: string; toDate: string }) => {
    const dates = dayKeys(window.fromDate, window.toDate);
    const byDay = new Map(
      dates.map((date) => {
        const meta = aggregateMeta(adsByDay.get(date) ?? []);
        return [
          date,
          {
            commerce: aggregateOrders(ordersByDay.get(date) ?? [], store.currencyCode),
            // A day with no ad rows has no known spend: a null point, not 0.
            spend: spendByDay ? (spendByDay.get(date) ?? null) : meta.sourceRows > 0 ? meta.spend : null,
          },
        ];
      }),
    );
    return { dates, byDay };
  };
  const current = period(windows.current);
  const previous = period(windows.comparison);
  const both = (pick: (day: ReturnType<typeof period>['byDay'] extends Map<string, infer V> ? V : never) => number | null) =>
    dailyMetricSeries(current, previous, pick);

  return {
    revenue: both((d) => d.commerce.netOrderValue),
    orders: both((d) => d.commerce.orders),
    aov: both((d) => d.commerce.aov),
    units: both((d) => d.commerce.units),
    refunds: both((d) => d.commerce.refunds),
    adSpend: both((d) => d.spend),
    blendedRoas: both((d) => (d.spend !== null && d.spend > 0 ? d.commerce.netOrderValue / d.spend : null)),
  };
}
