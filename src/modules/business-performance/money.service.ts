import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, dateWindow, storeDate } from '../../lib/store-dates.js';
import { adFreshnessNotes, unifiedAdvertisingService, type UnifiedAdvertisingService } from '../advertising/index.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { operatingCostService, paymentFeeService, returnsService, shippingCostService } from '../costs/index.js';
import type { OperatingCostService, PaymentFeeService, ReturnsService, ShippingCostService } from '../costs/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { courierOutcomesService, type CourierOutcomesService } from '../shipments/index.js';
import { adSpendDays } from './ad-spend-days.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { orderCashCosts, orderMoney, recordedReturnShipping, unknownCashCosts } from './money-inputs.js';
import { buildMoneyFlow, courierCash } from './money-flow.js';
import { applyDeliveredBasis, BASIS_UNAVAILABLE, DELIVERED_LOOKBACK_DAYS, REVENUE_BASES, type BasisOrder, type RevenueBasis } from './revenue-basis.js';
import { buildCourierMetrics, buildMoneyMetrics, totalCostsOf } from './money-metrics.js';
import { buildMoneyStatement, lineChange, type DayMoney, type Line, type OrderMoney, type Statement } from './money-statement.js';

export const MONEY_CONTRACT_VERSION = 1;

export const moneyQuerySchema = analyticsRangeQuerySchema.and(
  z.object({
    groupBy: z.enum(['day', 'week', 'month']).default('day'),
    /** When revenue counts: the day the order was placed (default) or the day it was delivered. */
    basis: z.enum(REVENUE_BASES).default('ORDER_PLACED'),
    compare: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
  }),
);
export type MoneyQuery = z.infer<typeof moneyQuerySchema>;
/** A query as callers build it: the basis is optional and means ORDER_PLACED. */
export type MoneyReadQuery = Omit<MoneyQuery, 'basis'> & { basis?: RevenueBasis };

type DataQualityItem = { code: string; severity: 'INFO' | 'WARNING'; message: string; count?: number; /** The ad channel and the last day its spend is known for. */ provider?: string; date?: string | null };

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

type ExpenseGroups = NonNullable<Awaited<ReturnType<OperatingCostService['operating']>>['expenses']>;
/** `expenses`: fixed and one-off costs of the range per group and per department (AHM-324). Only with the store flag `expenses`. */
type StatementWithExpenses = Statement & { expenses?: ExpenseGroups };
const withExpenses = (total: Statement, expenses: ExpenseGroups | undefined): StatementWithExpenses => (expenses ? { ...total, expenses } : total);

/** What one order is missing, for the screens that say how many things a figure waits for. */
export interface OrderGaps {
  unitsWithoutCost: number;
  unreadableLines: number;
  refundsWithoutProduct: number;
}

export class MoneyService {
  constructor(
    private readonly repository = new BusinessPerformanceRepository(),
    private readonly returns: ReturnsService = returnsService,
    private readonly shipping: ShippingCostService = shippingCostService,
    private readonly fees: PaymentFeeService = paymentFeeService,
    private readonly operating: OperatingCostService = operatingCostService,
    private readonly advertising: UnifiedAdvertisingService = unifiedAdvertisingService,
    private readonly now: () => Date = () => new Date(),
    private readonly outcomes: Pick<CourierOutcomesService, 'orderOutcomes'> = courierOutcomesService,
    private readonly flags: Pick<typeof featureFlagService, 'isEnabled'> = featureFlagService,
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
    const rows: Array<{ orderId: string; date: string; money: OrderMoney; returnLossUnknown: boolean; returnLossRecognised: number; returnShipping: number | null | undefined; gaps: OrderGaps; bySetting?: true }> = [];
    let cancelled = 0;
    let otherCurrency = 0;
    let taxNotRead = 0;
    for (const row of orders.rows) {
      if (row.cancelled) {
        cancelled += 1;
        continue;
      }
      if (row.view.currency !== currency) {
        otherCurrency += 1;
        continue;
      }
      const shippingUnread = orders.withoutTax && shippingByOrder.get(row.view.orderId)?.charged === null;
      if (shippingUnread || row.view.economics.lines.some((line) => line.revenue.reason === 'TAX_NOT_READ')) taxNotRead += 1;
      const loss = row.view.returnLoss;
      rows.push({
        orderId: row.view.orderId,
        date: row.orderDate,
        money: orderMoney({
          date: row.orderDate,
          lines: row.view.economics.lines,
          unallocatedRefunds: row.view.economics.unallocatedRefunds.length,
          ...(orders.withoutTax ? { taxCollected: row.taxCollected ?? null } : {}),
          costs: row.resolvedCosts,
          shipping: shippingByOrder.get(row.view.orderId) ?? null,
          fees: feesByOrder.get(row.view.orderId) ?? null,
        }),
        returnLossRecognised: loss ? loss.returnLoss.recognisedTotal : 0,
        returnShipping: recordedReturnShipping(row.view.costs, currency),
        ...(row.view.bySetting ? { bySetting: true as const } : {}),
        gaps: {
          unitsWithoutCost: row.view.economics.lines.reduce((sum, line) => sum + (line.cogs.status === 'KNOWN' ? 0 : line.units.sold), 0),
          unreadableLines: row.view.economics.lines.filter((line) => line.revenue.status !== 'KNOWN' && line.revenue.reason !== 'TAX_NOT_READ').length,
          refundsWithoutProduct: row.view.economics.unallocatedRefunds.length,
        },
        returnLossUnknown: Boolean(loss && row.view.returnedUnits > 0 && (loss.returnLoss.status === 'UNKNOWN' || loss.returnLoss.status === 'INCOMPLETE')),
      });
    }
    return { rows, shipping, counts: { total: orders.rows.length, cancelled, otherCurrency, counted: rows.length }, withoutTax: orders.withoutTax === true, taxNotRead, truncated: orders.truncated || shipping.truncated || fees.truncated };
  }

  /**
   * What the cash forecast needs from the statement, in one pass over the orders: each order's costs besides the product, and
   * ad spend per day. The same figures as the Money screen, so the two agree. A day with spend in another currency is null.
   */
  async cashInputs(storeId: string, range: { ordersFrom: string; adsFrom: string; to: string }, currency: string) {
    const [level, ads] = await Promise.all([this.orderLevel(storeId, range.ordersFrom, range.to, currency), this.advertising.dailySpend(storeId, range.adsFrom, range.to)]);
    const adSpend = new Map<string, number | null>();
    for (const day of ads.days) {
      const before = adSpend.has(day.date) ? adSpend.get(day.date)! : 0;
      adSpend.set(day.date, before === null || day.unavailable > 0 ? null : before + day.amount);
    }
    return {
      truncated: level.truncated,
      otherCurrency: level.counts.otherCurrency,
      orders: new Map(level.rows.map((r) => [r.orderId, { date: r.date, costs: orderCashCosts(r.money), unknownCosts: unknownCashCosts(r.money), returnShipping: r.returnShipping }])),
      adSpend,
      adSpendBlocked: ads.blocked !== null,
      /** When every ad channel was last read. Undefined without one: nothing is spent on ads. */
      adsSyncedAt: ads.accountCount > 0 ? ads.syncedAt : undefined,
    };
  }

  /** The orders of a range with money, as the chosen basis counts them (AHM-273). */
  private async basisLevel(storeId: string, from: string, to: string, store: { currencyCode: string; ianaTimezone: string }, basis: RevenueBasis) {
    if (basis === 'ORDER_PLACED') return { level: await this.orderLevel(storeId, from, to, store.currencyCode), delivered: null };
    // Orders delivered in the range can have been placed earlier.
    const wideFrom = addDateDays(from, -DELIVERED_LOOKBACK_DAYS);
    const [level, outcomes] = await Promise.all([this.orderLevel(storeId, wideFrom, to, store.currencyCode), this.outcomes.orderOutcomes(storeId, { from: wideFrom, to, days: 1 })]);
    const dims = await this.repository.orderDimensions(storeId, level.rows.map((r) => r.orderId));
    const connectedSince = outcomes.connectedSince;
    const basisOrders: BasisOrder[] = level.rows.map((r) => {
      const dim = dims.get(r.orderId);
      const found = outcomes.byOrder.get(r.orderId);
      return {
        orderId: r.orderId,
        orderDate: r.date,
        money: r.money,
        fulfilled: dim?.fulfilled === true,
        shipment: found ? { verified: found.verified, eventDate: found.eventAt ? storeDate(found.eventAt, store.ianaTimezone) : null } : null,
        noShipmentExpected: connectedSince === null || (dim !== undefined && dim.createdAt < connectedSince),
      };
    });
    const result = applyDeliveredBasis(basisOrders, { from, to });
    // Each row keeps its own return-loss flags, with the day its money now counts.
    const original = new Map(level.rows.map((r) => [r.orderId, r]));
    const rows = result.orders.map(({ orderId, money }) => ({ orderId, date: money.date, money, gaps: original.get(orderId)!.gaps, returnShipping: original.get(orderId)?.returnShipping, returnLossUnknown: original.get(orderId)?.returnLossUnknown ?? false, returnLossRecognised: original.get(orderId)?.returnLossRecognised ?? 0, ...(original.get(orderId)?.bySetting ? { bySetting: true as const } : {}) }));
    return { level: { ...level, rows, truncated: level.truncated || outcomes.truncated }, delivered: { ...result, courierConnected: connectedSince !== null } };
  }

  /** Everything the statement needs for one store-local date range. */
  private async gather(storeId: string, from: string, to: string, store: { currencyCode: string; ianaTimezone: string }, basis: RevenueBasis = 'ORDER_PLACED') {
    const { level, delivered } = await this.basisLevel(storeId, from, to, store, basis);
    const today = storeDate(this.now(), store.ianaTimezone);
    const [operating, spend, returnLoss] = await Promise.all([
      this.operating.operating(storeId, { from, to, days: 1 }),
      adSpendDays({ advertising: this.advertising, flags: this.flags }, storeId, { from, to, today, timeZone: store.ianaTimezone }),
      this.returns.returnLossByDay(storeId, from, to),
    ]);
    const { read: ads, channels: adChannels } = spend;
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
    const expensesUnavailable = new Map<string, { fixed: string[]; oneOff: string[] }>();
    for (const u of operating.unavailable) {
      if (u.covers) {
        // A payment of an expense: every day it covers has a part of the cost that is not known.
        for (let day = u.covers.from < from ? from : u.covers.from; day <= u.covers.to && day <= to; day = addDateDays(day, 1)) {
          const on = expensesUnavailable.get(day) ?? { fixed: [], oneOff: [] };
          on[u.kind === 'FIXED' ? 'fixed' : 'oneOff'].push(`${u.id}:${u.covers.from}`);
          expensesUnavailable.set(day, on);
        }
      } else if (u.kind === 'FIXED') {
        const day = `${u.when}-01` < from ? from : `${u.when}-01`;
        unavailableFixed.set(day, (unavailableFixed.get(day) ?? 0) + 1);
      } else unavailableOneOff.set(u.when, (unavailableOneOff.get(u.when) ?? 0) + 1);
    }
    const days: DayMoney[] = dates.map((date) => ({
      date,
      adSpend: spend.byDate.get(date) ?? [],
      fixed: operatingByDate.get(date)?.fixed ?? 0,
      oneOff: operatingByDate.get(date)?.oneOff ?? 0,
      returnLoss: returnLoss.days.get(date)?.confirmed ?? 0,
      returnLossPending: 0,
      fixedUnavailable: unavailableFixed.get(date) ?? 0,
      oneOffUnavailable: unavailableOneOff.get(date) ?? 0,
      returnLossUnknown: returnLossUnknownByDate.get(date) ?? 0,
      ...(expensesUnavailable.has(date) ? { expensesUnavailable: expensesUnavailable.get(date)! } : {}),
    }));

    if (adChannels) quality.push(...adFreshnessNotes(adChannels, to));
    if (cancelled > 0) quality.push({ code: 'ORDERS_CANCELLED_EXCLUDED', severity: 'INFO', message: 'Cancelled orders are left out of every line.', count: cancelled });
    if (otherCurrency > 0) quality.push({ code: 'ORDERS_OTHER_CURRENCY', severity: 'WARNING', message: 'Orders in another currency are not converted and are left out of every amount.', count: otherCurrency });
    if (level.truncated) quality.push({ code: 'ORDERS_TRUNCATED', severity: 'WARNING', message: 'The period has more orders than one statement reads. Pick a shorter period.' });
    // Said wherever the number is shown: it is the store's own statement, not something anyone checked.
    const returnsBySetting = level.rows.filter((r) => 'bySetting' in r && r.bySetting).length;
    if (returnsBySetting > 0) quality.push({ code: 'RETURNS_BY_SETTING', severity: 'INFO', message: `${returnsBySetting} returned ${returnsBySetting === 1 ? 'order counts' : 'orders count'} as back in stock by your setting.`, count: returnsBySetting });
    if (level.taxNotRead > 0) quality.push({ code: 'TAX_NOT_READ', severity: 'WARNING', message: 'The tax in the prices of these orders is not read from Shopify yet, so their sales or shipping without tax are Unknown. Reading the order history again fixes it.', count: level.taxNotRead });
    if (ads.blocked) quality.push({ code: 'AD_SPEND_UNAVAILABLE', severity: 'WARNING', message: 'Ad spend could not be read for this plan until an ad channel is chosen, so it is Unknown, not zero.' });
    if (returnLoss.pending !== 0) quality.push({ code: 'RETURN_LOSS_PENDING', severity: 'INFO', message: 'Some return-loss costs are recorded but not confirmed yet. They are shown apart and not in net profit.' });
    return { moneyOrders, days, ads, adChannels, noAdChannels: spend.noAdChannels, connectedChannels: spend.connectedChannels, shipping, quality, counts, returnsBySetting, withoutTax: level.withoutTax, pendingReturnLoss: returnLoss.pending, delivered, expenses: operating.expenses, rows: level.rows, truncated: level.truncated, taxNotRead: level.taxNotRead };
  }

  /**
   * One store-local period as the statement counts it, with what a screen needs to say what is missing (AHM-325). The profit and
   * loss page is this answer in another order: there is no second calculation.
   */
  async period(storeId: string, from: string, to: string, store: { currencyCode: string; ianaTimezone: string }) {
    const current = await this.gather(storeId, from, to, store);
    const { total } = buildMoneyStatement({ from, to, groupBy: 'month', orders: current.moneyOrders, days: current.days, noAdChannels: current.noAdChannels, connectedChannels: current.connectedChannels, withoutTax: current.withoutTax });
    return { ...current, total: withExpenses(total, current.expenses) };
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

  async read(storeId: string, query: MoneyReadQuery) {
    const basis: RevenueBasis = query.basis ?? 'ORDER_PLACED';
    const unavailable = BASIS_UNAVAILABLE[basis];
    if (unavailable) throw new AppError(`Revenue cannot be counted by ${basis} yet. ${unavailable}`, 409, 'MONEY_BASIS_UNAVAILABLE');
    const { store, from, to, length } = await this.resolveRange(storeId, query);

    const current = await this.gather(storeId, from, to, store, basis);
    const { noAdChannels, connectedChannels } = current;
    const { buckets, total } = buildMoneyStatement({ from, to, groupBy: query.groupBy, orders: current.moneyOrders, days: current.days, noAdChannels, connectedChannels, withoutTax: current.withoutTax });
    total.costs.returnLoss.pendingAmount = current.pendingReturnLoss;
    total.costs.returnLoss.notes.push(...current.quality.filter((item) => item.code === 'RETURNS_BY_SETTING').map((item) => item.message));
    const dayBuckets =
      query.groupBy === 'day'
        ? buckets
        : buildMoneyStatement({ from, to, groupBy: 'day', orders: current.moneyOrders, days: current.days, noAdChannels, connectedChannels, withoutTax: current.withoutTax }).buckets;
    let previousForMetrics: { total: Statement; days: Array<{ from: string; statement: Statement }>; hasData: boolean } | null = null;
    let previousCourier: ReturnType<typeof courierCash> | null = null;

    let comparison: { range: { from: string; to: string }; total: StatementWithExpenses; changes: Record<string, { absolute: number; percent: number | null } | null> } | null = null;
    if (query.compare) {
      const prevTo = addDateDays(from, -1);
      const prevFrom = addDateDays(prevTo, -(length - 1));
      const previous = await this.gather(storeId, prevFrom, prevTo, store, basis);
      const prevBuilt = buildMoneyStatement({ from: prevFrom, to: prevTo, groupBy: 'day', orders: previous.moneyOrders, days: previous.days, noAdChannels: previous.noAdChannels, withoutTax: previous.withoutTax });
      const prevTotal = prevBuilt.total;
      if (current.shipping.courierConnected) {
        const prevWindow = dateWindow(prevFrom, prevTo, store.ianaTimezone);
        previousCourier = courierCash(await this.repository.courierCash(storeId, prevWindow.instantFrom, prevWindow.instantTo), store.currencyCode);
      }
      previousForMetrics = { total: prevTotal, days: prevBuilt.buckets.map((b) => ({ from: b.from, statement: b.statement })), hasData: previous.moneyOrders.length > 0 };
      comparison = {
        range: { from: prevFrom, to: prevTo },
        total: withExpenses(prevTotal, previous.expenses),
        changes: Object.fromEntries(COMPARED.map(([key, pick]) => [key, lineChange(pick(total), pick(prevTotal))])),
      };
    }

    const courierConnected = current.shipping.courierConnected;
    // Real money by stage: Shopify, after costs, Bosta and the payment gateways, each on the day its source reports (no assumed delay).
    const window = dateWindow(from, to, store.ianaTimezone);
    const [courierRows, gatewayCash] = await Promise.all([
      this.repository.courierCash(storeId, window.instantFrom, window.instantTo),
      this.repository.gatewayCash(storeId, window.instantFrom, window.instantTo),
    ]);
    const moneyFlow = buildMoneyFlow({
      currency: store.currencyCode,
      netRevenue: total.revenue.netRevenue,
      netProfit: total.netProfit,
      courier: { connected: courierConnected, rows: courierRows },
      gateways: gatewayCash,
    });
    const onDelivered = basis !== 'ORDER_PLACED';
    const deliveredAssumed = onDelivered && (current.delivered?.counted.assumed ?? 0) > 0;
    const deliveredConfirmed = onDelivered && (current.delivered?.counted.courierConfirmed ?? 0) > 0;
    if (onDelivered && current.delivered) {
      const d = current.delivered;
      if (d.pending.orders > 0) current.quality.push({ code: 'PENDING_DELIVERY', severity: 'INFO', message: 'These orders are not delivered yet, so they are not revenue. They are listed under Pending delivery.', count: d.pending.orders });
      if (d.counted.withoutDeliveryDate > 0) current.quality.push({ code: 'DELIVERY_DATE_MISSING', severity: 'WARNING', message: 'The courier confirmed these deliveries without a date, so they are counted on the day the order was placed.', count: d.counted.withoutDeliveryDate });
    }
    return {
      contractVersion: MONEY_CONTRACT_VERSION,
      range: { from, to, timezone: store.ianaTimezone },
      groupBy: query.groupBy,
      currency: store.currencyCode,
      revenueBasis: {
        applied: basis,
        available: Object.fromEntries(REVENUE_BASES.map((b) => [b, !BASIS_UNAVAILABLE[b]])) as Record<RevenueBasis, boolean>,
        unavailableReasons: BASIS_UNAVAILABLE,
        /** Only under DELIVERED: orders placed in the range that are not delivered yet, and how delivery was decided. */
        pendingDelivery: onDelivered && current.delivered ? current.delivered.pending : null,
        deliveredBy: !onDelivered ? null : deliveredConfirmed && deliveredAssumed ? 'MIXED' : deliveredConfirmed ? 'COURIER_CONFIRMED' : 'ASSUMED',
        counted: onDelivered && current.delivered ? current.delivered.counted : null,
        lookbackDays: onDelivered ? DELIVERED_LOOKBACK_DAYS : null,
      },
      basis: {
        orderDate: onDelivered
          ? `Revenue and the costs of an order are dated by the day it was delivered (courier-confirmed), or by the day it was placed when no courier covers it (Assumed). Orders placed up to ${DELIVERED_LOOKBACK_DAYS} days earlier are counted when delivered in the range. Ad spend stays on the day it was spent.`
          : 'Orders are dated by the day they were created in the store timezone. A refund reduces the day the order was placed.',
        revenue: current.withoutTax
          ? 'Product lines after discounts and refunds, without the VAT inside prices, which is the line "VAT collected from customers". Customer-paid shipping is its own line, also without its VAT.'
          : 'Product lines after discounts and refunds, at your Shopify prices: VAT is included when your prices include it. Customer-paid shipping is its own line.',
        returnLoss: 'Dated by the day each cost was confirmed. Unconfirmed costs are pending and not in net profit.',
        derived: 'netProfit = netRevenue + shippingCharged - cogs - shippingCost - paymentFees - returnLoss - otherCosts - adSpend - fixedCosts - oneOffExpenses',
        unknown: 'A missing input is Unknown: the line has amount null and a state of PARTIAL or UNKNOWN. knownAmount adds only what is known.',
      },
      courier: {
        connected: courierConnected,
        mode: (courierConnected ? 'COURIER_CONNECTED_OUTCOMES_PENDING' : 'NO_COURIER') as 'COURIER_CONNECTED_OUTCOMES_PENDING' | 'NO_COURIER',
        lineModes: {
          revenue: onDelivered ? (deliveredConfirmed && deliveredAssumed ? 'DELIVERED_MIXED' : deliveredConfirmed ? 'DELIVERED_COURIER_CONFIRMED' : 'DELIVERED_ASSUMED') : 'ASSUMED_AT_ORDER_CREATION',
          shippingCost: [...new Set(current.shipping.rows.map((r) => r.source))].sort(),
          paymentFees: 'ACTUAL_OR_ESTIMATED_PER_ORDER',
        },
        refusedOrderLosses: {
          state: 'NOT_AVAILABLE' as const,
          message: courierConnected ? 'Courier-confirmed outcomes do not feed this statement yet.' : 'Connect a courier to see this.',
        },
      },
      orders: current.counts,
      /** Per ad channel, the last day whose spend is known. A day after it in the daily list is not a day without spend. Null while the store's `ad-spend-freshness` flag is off. */
      adChannels: current.adChannels,
      moneyFlow,
      /** Each period with its own total costs, so no screen adds the parts up again. Null when a part is Unknown. */
      buckets: buckets.map((bucket) => ({ ...bucket, totalCosts: totalCostsOf(bucket.statement) })),
      total: withExpenses(total, current.expenses),
      comparison,
      /** Every line in the shared metric shape (AHM-315): previous period, change, goodWhen, daily series and share. */
      metrics: {
        ...buildMoneyMetrics({
          current: { total, days: dayBuckets.map((b) => ({ from: b.from, statement: b.statement })) },
          previous: previousForMetrics,
          revenueState: onDelivered && deliveredConfirmed && !deliveredAssumed ? 'COURIER_CONFIRMED' : 'ASSUMED',
          deliveredBasis: onDelivered,
        }),
        // Courier cash cards exist only with a courier connected; without one the screen shows the connect-a-courier state.
        ...(moneyFlow.courier?.connected ? buildCourierMetrics(moneyFlow.courier, previousCourier) : {}),
      },
      dataQuality: current.quality,
    };
  }
}

export const moneyService = new MoneyService();
