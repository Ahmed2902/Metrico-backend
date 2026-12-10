import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { unifiedAdvertisingService, type UnifiedAdvertisingService } from '../advertising/index.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { operatingCostService, paymentFeeService, returnsService, shippingCostService } from '../costs/index.js';
import type { OperatingCostService, PaymentFeeService, ReturnsService, ShippingCostService } from '../costs/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { orderMoney } from './money-inputs.js';
import { AD_PROVIDERS, buildMoneyStatement, lineChange, type DayMoney, type Line, type OrderMoney, type Statement } from './money-statement.js';

export const MONEY_CONTRACT_VERSION = 1;

export const moneyQuerySchema = analyticsRangeQuerySchema.and(
  z.object({
    groupBy: z.enum(['day', 'week', 'month']).default('day'),
    compare: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
  }),
);
export type MoneyQuery = z.infer<typeof moneyQuerySchema>;

type DataQualityItem = { code: string; severity: 'INFO' | 'WARNING'; message: string; count?: number };

/** Lines that can be compared with the previous period. */
const COMPARED: Array<[string, (s: Statement) => Line]> = [
  ['grossSales', (s) => s.revenue.grossSales],
  ['refunds', (s) => s.revenue.refunds],
  ['netRevenue', (s) => s.revenue.netRevenue],
  ['cogs', (s) => s.costs.cogs],
  ['shippingCost', (s) => s.costs.shippingCost],
  ['paymentFees', (s) => s.costs.paymentFees],
  ['adSpend', (s) => s.adSpend],
  ['contributionAfterAds', (s) => s.contributionAfterAds],
  ['netProfit', (s) => s.netProfit],
];

export class MoneyService {
  constructor(
    private readonly repository = new BusinessPerformanceRepository(),
    private readonly returns: ReturnsService = returnsService,
    private readonly shipping: ShippingCostService = shippingCostService,
    private readonly fees: PaymentFeeService = paymentFeeService,
    private readonly operating: OperatingCostService = operatingCostService,
    private readonly advertising: UnifiedAdvertisingService = unifiedAdvertisingService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Per-order money for one store-local date range: every counted order with its own figures. Cancelled, test-currency and foreign-currency orders are counted, not included. */
  async orderLevel(storeId: string, from: string, to: string, currency: string) {
    const [orders, shipping, fees] = await Promise.all([
      this.returns.rangeOrders(storeId, from, to),
      this.shipping.rangeRows(storeId, from, to),
      this.fees.rangeRows(storeId, from, to),
    ]);
    const shippingByOrder = new Map(shipping.rows.map((r) => [r.orderId, r]));
    const feesByOrder = new Map(fees.rows.map((r) => [r.orderId, r]));
    const rows: Array<{ orderId: string; date: string; money: OrderMoney; returnLossUnknown: boolean; returnLossRecognised: number }> = [];
    let cancelled = 0;
    let otherCurrency = 0;
    for (const row of orders.rows) {
      if (row.cancelled) {
        cancelled += 1;
        continue;
      }
      if (row.view.currency !== currency) {
        otherCurrency += 1;
        continue;
      }
      const loss = row.view.returnLoss;
      rows.push({
        orderId: row.view.orderId,
        date: row.orderDate,
        money: orderMoney({
          date: row.orderDate,
          lines: row.view.economics.lines,
          unallocatedRefunds: row.view.economics.unallocatedRefunds.length,
          costs: row.resolvedCosts,
          shipping: shippingByOrder.get(row.view.orderId) ?? null,
          fees: feesByOrder.get(row.view.orderId) ?? null,
        }),
        returnLossRecognised: loss ? loss.returnLoss.recognisedTotal : 0,
        returnLossUnknown: Boolean(loss && row.view.returnedUnits > 0 && (loss.returnLoss.status === 'UNKNOWN' || loss.returnLoss.status === 'INCOMPLETE')),
      });
    }
    return { rows, shipping, counts: { total: orders.rows.length, cancelled, otherCurrency, counted: rows.length }, truncated: orders.truncated || shipping.truncated || fees.truncated };
  }

  /** Everything the statement needs for one store-local date range. */
  private async gather(storeId: string, from: string, to: string, currency: string) {
    const [level, operating, ads, returnLoss] = await Promise.all([
      this.orderLevel(storeId, from, to, currency),
      this.operating.operating(storeId, { from, to, days: 1 }),
      this.advertising.dailySpend(storeId, from, to),
      this.returns.returnLossByDay(storeId, from, to),
    ]);
    const { shipping, counts } = level;
    const { cancelled, otherCurrency } = counts;

    const quality: DataQualityItem[] = [];
    const moneyOrders: OrderMoney[] = level.rows.map((r) => r.money);
    const returnLossUnknownByDate = new Map<string, number>();
    for (const r of level.rows) if (r.returnLossUnknown) returnLossUnknownByDate.set(r.date, (returnLossUnknownByDate.get(r.date) ?? 0) + 1);

    // One DayMoney per date in the range.
    const dates: string[] = [];
    for (let d = from; d <= to; d = addDateDays(d, 1)) dates.push(d);
    const operatingByDate = new Map(operating.days.map((d) => [d.date, d]));
    const unavailableFixed = new Map<string, number>();
    const unavailableOneOff = new Map<string, number>();
    for (const u of operating.unavailable) {
      if (u.kind === 'FIXED') {
        const day = `${u.when}-01` < from ? from : `${u.when}-01`;
        unavailableFixed.set(day, (unavailableFixed.get(day) ?? 0) + 1);
      } else unavailableOneOff.set(u.when, (unavailableOneOff.get(u.when) ?? 0) + 1);
    }
    const adsByDate = new Map<string, DayMoney['adSpend']>();
    for (const a of ads.days) adsByDate.set(a.date, [...(adsByDate.get(a.date) ?? []), { provider: a.provider, amount: a.amount, unavailable: a.unavailable }]);
    const days: DayMoney[] = dates.map((date) => ({
      date,
      adSpend: adsByDate.get(date) ?? [],
      fixed: operatingByDate.get(date)?.fixed ?? 0,
      oneOff: operatingByDate.get(date)?.oneOff ?? 0,
      returnLoss: returnLoss.days.get(date)?.confirmed ?? 0,
      returnLossPending: 0,
      fixedUnavailable: unavailableFixed.get(date) ?? 0,
      oneOffUnavailable: unavailableOneOff.get(date) ?? 0,
      returnLossUnknown: returnLossUnknownByDate.get(date) ?? 0,
    }));

    // An ad channel the plan will not let us read leaves ad spend Unknown on every day, not zero.
    if (ads.blocked) for (const d of days) d.adSpend = AD_PROVIDERS.map((provider) => ({ provider, amount: 0, unavailable: 1 }));

    if (cancelled > 0) quality.push({ code: 'ORDERS_CANCELLED_EXCLUDED', severity: 'INFO', message: 'Cancelled orders are left out of every line.', count: cancelled });
    if (otherCurrency > 0) quality.push({ code: 'ORDERS_OTHER_CURRENCY', severity: 'WARNING', message: 'Orders in another currency are not converted and are left out of every amount.', count: otherCurrency });
    if (level.truncated) quality.push({ code: 'ORDERS_TRUNCATED', severity: 'WARNING', message: 'The period has more orders than one statement reads. Pick a shorter period.' });
    if (ads.blocked) quality.push({ code: 'AD_SPEND_UNAVAILABLE', severity: 'WARNING', message: 'Ad spend could not be read for this plan until an ad channel is chosen, so it is Unknown, not zero.' });
    if (returnLoss.pending !== 0) quality.push({ code: 'RETURN_LOSS_PENDING', severity: 'INFO', message: 'Some return-loss costs are recorded but not confirmed yet. They are shown apart and not in net profit.' });
    return { moneyOrders, days, ads, shipping, quality, counts, pendingReturnLoss: returnLoss.pending };
  }

  /** The store-local date range of a query, and the store's currency and timezone. */
  async resolveRange(storeId: string, query: { from?: string; to?: string; days: number }) {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const from = query.from ?? addDateDays(today, -(query.days - 1));
    const to = query.to ?? today;
    if (from > to) throw new AppError('from must not be after to', 400, 'MONEY_BAD_RANGE');
    const length = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
    return { store, from, to, length };
  }

  async read(storeId: string, query: MoneyQuery) {
    const { store, from, to, length } = await this.resolveRange(storeId, query);

    const current = await this.gather(storeId, from, to, store.currencyCode);
    const noAdChannels = current.ads.connectedProviders.length === 0 && !current.ads.blocked;
    const { buckets, total } = buildMoneyStatement({ from, to, groupBy: query.groupBy, orders: current.moneyOrders, days: current.days, noAdChannels, connectedChannels: current.ads.blocked ? null : current.ads.connectedProviders });
    total.costs.returnLoss.pendingAmount = current.pendingReturnLoss;

    let comparison: { range: { from: string; to: string }; total: Statement; changes: Record<string, { absolute: number; percent: number | null } | null> } | null = null;
    if (query.compare) {
      const prevTo = addDateDays(from, -1);
      const prevFrom = addDateDays(prevTo, -(length - 1));
      const previous = await this.gather(storeId, prevFrom, prevTo, store.currencyCode);
      const prevNoAds = previous.ads.connectedProviders.length === 0 && !previous.ads.blocked;
      const prevTotal = buildMoneyStatement({ from: prevFrom, to: prevTo, groupBy: 'month', orders: previous.moneyOrders, days: previous.days, noAdChannels: prevNoAds }).total;
      comparison = {
        range: { from: prevFrom, to: prevTo },
        total: prevTotal,
        changes: Object.fromEntries(COMPARED.map(([key, pick]) => [key, lineChange(pick(total), pick(prevTotal))])),
      };
    }

    const courierConnected = current.shipping.courierConnected;
    return {
      contractVersion: MONEY_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone },
      groupBy: query.groupBy,
      currency: store.currencyCode,
      basis: {
        orderDate: 'Orders are dated by the day they were created in the store timezone. A refund reduces the day the order was placed.',
        revenue: 'DISCOUNTED_TOTAL_EX_TAX, product lines only. Customer-paid shipping is its own line. Tax is not revenue.',
        returnLoss: 'Dated by the day each cost was confirmed. Unconfirmed costs are pending and not in net profit.',
        derived: 'netProfit = netRevenue + shippingCharged - cogs - shippingCost - paymentFees - returnLoss - otherCosts - adSpend - fixedCosts - oneOffExpenses',
        unknown: 'A missing input is Unknown: the line has amount null and a state of PARTIAL or UNKNOWN. knownAmount adds only what is known.',
      },
      courier: {
        connected: courierConnected,
        mode: (courierConnected ? 'COURIER_CONNECTED_OUTCOMES_PENDING' : 'NO_COURIER') as 'COURIER_CONNECTED_OUTCOMES_PENDING' | 'NO_COURIER',
        lineModes: {
          revenue: 'ASSUMED_AT_ORDER_CREATION',
          shippingCost: [...new Set(current.shipping.rows.map((r) => r.source))].sort(),
          paymentFees: 'ACTUAL_OR_ESTIMATED_PER_ORDER',
        },
        refusedOrderLosses: {
          state: 'NOT_AVAILABLE' as const,
          message: courierConnected ? 'Courier-confirmed outcomes do not feed this statement yet.' : 'Connect a courier to see this.',
        },
      },
      orders: current.counts,
      buckets,
      total,
      comparison,
      dataQuality: current.quality,
    };
  }
}

export const moneyService = new MoneyService();
