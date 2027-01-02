import { storeDate } from '../../../lib/store-dates.js';
import type { AnalyticsWindows } from '../../../lib/store-dates.js';
import {
  aggregateMeta,
  aggregateOrders,
  dailyMetricSeries,
  dayKeys,
  orderDate,
  sumOrderSales,
  type AnalyticsRepository,
  type MetricSeries,
  type OrderSalesRow,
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

/** What is known of a day that is not whole. Null when nothing is: a part of 0 says nothing. `aov` is over the orders that can be read. */
function knownOfDay(rows: readonly OrderSalesRow[], spend: number) {
  const total = (pick: (row: OrderSalesRow) => number) => rows.reduce((sum, row) => sum + pick(row), 0);
  const read = total((r) => r.orders) - total((r) => r.unreadSales);
  return { netSales: sumOrderSales(rows).knownNetSales || null, aov: read > 0 ? total((r) => r.sales) / read : null, spend: spend || null };
}
const roas = (sales: number | null, spend: number | null) => (sales !== null && spend !== null && spend > 0 ? sales / spend : null);

/**
 * Daily series for the Home metrics (AHM-315): the selected range and the previous period, lined up by day.
 * Contribution after ads has no daily series because product costs are not split per day, so it is left out.
 */
export async function readOverviewSeries(
  repository: Pick<AnalyticsRepository, 'getOrders' | 'getOrderSales'>,
  advertising: Pick<AdvertisingAnalyticsRepository, 'getMetaRows'>,
  store: StoreContext,
  windows: AnalyticsWindows,
  /** Spend by day over every connected platform. Without it, Meta alone. */
  spendByDay?: ReadonlyMap<string, number | null>,
  /** What was read of the days of `spendByDay` that are not whole. */
  knownSpendByDay?: ReadonlyMap<string, number>,
): Promise<Record<string, MetricSeries>> {
  const [orders, sales, metaRows] = await Promise.all([
    repository.getOrders(store.id, windows.comparison.instantFrom, windows.current.instantTo),
    repository.getOrderSales({
      storeId: store.id, currency: store.currencyCode, currentFrom: windows.current.instantFrom, currentTo: windows.current.instantTo,
      comparisonFrom: windows.comparison.instantFrom, comparisonTo: windows.comparison.instantTo, timeZone: store.ianaTimezone,
    }),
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
  const salesByDay = groupBy(sales, (row) => `${row.period} ${row.day}`);
  const adsByDay = groupBy(
    metaRows.filter((row) => row.accountCurrency === store.currencyCode),
    (row) => row.date.toISOString().slice(0, 10),
  );

  const period = (window: { fromDate: string; toDate: string }, kind: 'CURRENT' | 'COMPARISON') => {
    const dates = dayKeys(window.fromDate, window.toDate);
    const byDay = new Map(
      dates.map((date) => {
        const sold = salesByDay.get(`${kind} ${date}`) ?? [];
        const meta = aggregateMeta(adsByDay.get(date) ?? []);
        return [
          date,
          {
            commerce: { ...aggregateOrders(ordersByDay.get(date) ?? [], store.currencyCode), ...sumOrderSales(sold) },
            known: knownOfDay(sold, knownSpendByDay?.get(date) ?? 0),
            // A day without a value has no known spend: a null point, not 0.
            spend: spendByDay ? (spendByDay.get(date) ?? null) : meta.sourceRows > 0 ? meta.spend : null,
          },
        ];
      }),
    );
    return { dates, byDay };
  };
  const current = period(windows.current, 'CURRENT');
  const previous = period(windows.comparison, 'COMPARISON');
  type Day = ReturnType<typeof period>['byDay'] extends Map<string, infer V> ? V : never;
  const both = (pick: (day: Day) => number | null, known?: (day: Day) => number | null) => dailyMetricSeries(current, previous, pick, known);
  const knownSpend = (d: Day) => d.spend ?? d.known.spend;
  const knownSales = (d: Day) => d.commerce.netSales ?? d.known.netSales;

  return {
    revenue: both((d) => d.commerce.netSales, knownSales),
    orders: both((d) => d.commerce.orders),
    aov: both((d) => d.commerce.aov, (d) => d.known.aov),
    units: both((d) => d.commerce.units),
    refunds: both((d) => d.commerce.refunds),
    adSpend: both((d) => d.spend, knownSpend),
    blendedRoas: both((d) => roas(d.commerce.netSales, d.spend), (d) => roas(knownSales(d), knownSpend(d))),
  };
}
