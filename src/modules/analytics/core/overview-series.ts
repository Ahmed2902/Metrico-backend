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
): Promise<Record<string, MetricSeries>> {
  const [orders, metaRows] = await Promise.all([
    repository.getOrders(store.id, windows.comparison.instantFrom, windows.current.instantTo),
    advertising.getMetaRows(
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
      dates.map((date) => [
        date,
        {
          commerce: aggregateOrders(ordersByDay.get(date) ?? [], store.currencyCode),
          ads: aggregateMeta(adsByDay.get(date) ?? []),
        },
      ]),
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
    // A day with no ad rows has no known spend: a null point, not 0.
    adSpend: both((d) => (d.ads.sourceRows > 0 ? d.ads.spend : null)),
    blendedRoas: both((d) =>
      d.ads.sourceRows > 0 && d.ads.spend > 0 ? d.commerce.netOrderValue / d.ads.spend : null,
    ),
  };
}
