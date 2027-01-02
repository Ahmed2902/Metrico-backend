import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, comparisonRange, dateWindow, storeDate, type CompareWith } from '../../lib/store-dates.js';
import type { CourierSales, OrderTrips } from '../../lib/closed-parcels.js';
import { profitWhy } from './profit-why.js';
import { adFreshnessNotes, unifiedAdvertisingService, type UnifiedAdvertisingService } from '../advertising/index.js';
import { analyticsRangeQuerySchema, compareWithSchema, dayKeys } from '../analytics-core/index.js';
import { adBill, adVatCostRates, adVatRates, operatingCostService, paymentFeeService, returnsService, shippingCostService } from '../costs/index.js';
import type { StoreAdVat, OperatingCostService, PaymentFeeService, ReturnsService, ShippingCostService } from '../costs/index.js';
import { COURIER_PROFIT, featureFlagService } from '../feature-flags/index.js';
import { courierOutcomesService, type CourierOutcomesService } from '../shipments/index.js';
import { adSpendDays } from './ad-spend-days.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { orderCashCosts, orderMoney, recordedReturnShipping, unknownCashCosts } from './money-inputs.js';
import { buildMoneyFlow, courierCash, courierCashByDay, type CourierCashRow } from './money-flow.js';
import { profitAndLossOrder } from './profit-and-loss-pages.js';
import { profitAndLossGaps } from './profit-and-loss.js';
import { applyDeliveredBasis, BASIS_UNAVAILABLE, DELIVERED_LOOKBACK_DAYS, REVENUE_BASES, type BasisOrder, type OrderDelivery, type RevenueBasis } from './revenue-basis.js';
import { buildCourierMetrics, buildMoneyMetrics, knownTotalCostsOf, missingOfLines, totalCostsOf, type CourierDays } from './money-metrics.js';
import { AD_PROVIDERS, buildMoneyStatement, lineChange, type AdProvider, type DayMoney, type Line, type OrderMoney, type Statement } from './money-statement.js';

export const MONEY_CONTRACT_VERSION = 1;

export const moneyQuerySchema = analyticsRangeQuerySchema.and(compareWithSchema).and(
  z.object({
    groupBy: z.enum(['day', 'week', 'month']).default('day'),
    /** When revenue counts: the day the order was placed or the day it was delivered. Left out: delivered with a courier connected, placed without one. */
    basis: z.enum(REVENUE_BASES).optional(),
    compare: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
  }),
);
export type MoneyQuery = z.infer<typeof moneyQuerySchema>;
/** A query as callers build it. */
export type MoneyReadQuery = Omit<MoneyQuery, 'basis'> & { basis?: RevenueBasis | undefined };

export const COMPARISON_NOT_COVERED = {
  code: 'COMPARISON_NOT_COVERED',
  severity: 'INFO' as const,
  message: 'Metrico does not have all the orders of the same dates last year, so there is nothing to compare with. It is not shown as a rise from zero.',
};

/** The period before starts earlier than the first order Metrico knows: a new shop, or a history that was not read further back. */
const comparisonPartlyCovered = (firstDay: string): DataQualityItem => ({
  code: 'COMPARISON_PARTLY_COVERED',
  severity: 'INFO',
  message: `The first order Metrico knows is of ${firstDay}, inside the period this one is compared with. That period is not complete, so a rise can look bigger than it is.`,
  date: firstDay,
});

/** VAT that is still inside the sales, shipping and profit of a period, for a store Metrico does not count without VAT yet. Null when there is none. */
export interface VatInSales {
  orders: number;
  /** Shopify's own tax of those orders as it is now, shipping included. */
  amount: number;
  /** Orders whose tax is not read yet, so the amount is at least this. */
  unread: number;
}
export const vatInSalesNote = (vat: VatInSales, currency: string): DataQualityItem => ({
  code: 'VAT_IN_SALES',
  severity: 'WARNING',
  message: `Your prices include VAT, so sales and profit here still have ${vat.unread > 0 ? 'at least ' : ''}${vat.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${currency} of it. That is not your money. Metrico takes it out by itself once it has checked the tax of your past orders.`,
  count: vat.orders,
});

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
  /** Refunds without a product whose amount cannot be counted: how much of it was shipping is not read. */
  refundsWithoutProduct: number;
}

interface CourierPeriod { from: string; to: string; rows: CourierCashRow[] }

export class MoneyService {
  constructor(
    private readonly repository = new BusinessPerformanceRepository(),
    private readonly returns: ReturnsService = returnsService,
    private readonly shipping: ShippingCostService = shippingCostService,
    private readonly fees: PaymentFeeService = paymentFeeService,
    private readonly operating: OperatingCostService = operatingCostService,
    private readonly advertising: UnifiedAdvertisingService = unifiedAdvertisingService,
    private readonly now: () => Date = () => new Date(),
    private readonly outcomes: Pick<CourierOutcomesService, 'orderOutcomes' | 'connectedSince'> = courierOutcomesService,
    private readonly flags: Pick<typeof featureFlagService, 'isEnabled'> = featureFlagService,
  ) {}

  /** What a statement counts sales by when nobody chose: delivery with a courier connected (REV-01), the order without one (REV-02). */
  async defaultBasis(storeId: string): Promise<RevenueBasis> {
    if (!(await this.flags.isEnabled(storeId, COURIER_PROFIT))) return 'ORDER_PLACED';
    return (await this.outcomes.connectedSince(storeId)) === null ? 'ORDER_PLACED' : 'DELIVERED';
  }

  /**
   * Per-order money for one store-local date range: every counted order with its own figures. Cancelled, test-currency and
   * foreign-currency orders are counted, not included. With `trips` a cancelled order whose parcel came back is a row too, marked.
   */
  async orderLevel(storeId: string, from: string, to: string, currency: string, trips?: OrderTrips) {
    const [orders, shipping, fees] = await Promise.all([
      this.returns.rangeOrders(storeId, from, to, trips),
      this.shipping.rangeRows(storeId, from, to, trips),
      this.fees.rangeRows(storeId, from, to, trips),
    ]);
    const shippingByOrder = new Map(shipping.rows.map((r) => [r.orderId, r]));
    const feesByOrder = new Map(fees.rows.map((r) => [r.orderId, r]));
    const rows: Array<{ orderId: string; date: string; money: OrderMoney; returnLossUnknown: boolean; returnLossRecognised: number; returnShipping: number | null | undefined; gaps: OrderGaps; bySetting?: true; taxNotRead?: true; cancelled?: true }> = [];
    let cancelled = 0;
    let otherCurrency = 0;
    for (const row of orders.rows) {
      if (row.cancelled && !(trips && shippingByOrder.has(row.view.orderId))) {
        cancelled += 1;
        continue;
      }
      if (row.view.currency !== currency) {
        otherCurrency += 1;
        continue;
      }
      const shippingUnread = orders.withoutTax && shippingByOrder.get(row.view.orderId)?.charged === null;
      const taxNotRead = shippingUnread || row.view.economics.lines.some((line) => line.revenue.reason === 'TAX_NOT_READ');
      const loss = row.view.returnLoss;
      rows.push({
        orderId: row.view.orderId,
        date: row.orderDate,
        money: orderMoney({
          date: row.orderDate,
          lines: row.view.economics.lines,
          refundedOnOrder: row.view.economics.refundedOnOrder,
          ...(orders.withoutTax ? { taxCollected: row.taxCollected ?? null } : {}),
          costs: row.resolvedCosts,
          shipping: shippingByOrder.get(row.view.orderId) ?? null,
          fees: feesByOrder.get(row.view.orderId) ?? null,
        }),
        returnLossRecognised: loss ? loss.returnLoss.recognisedTotal : 0,
        returnShipping: recordedReturnShipping(row.view.costs, currency),
        ...(row.view.bySetting ? { bySetting: true as const } : {}),
        ...(taxNotRead ? { taxNotRead: true as const } : {}),
        ...(row.cancelled ? { cancelled: true as const } : {}),
        gaps: {
          unitsWithoutCost: row.view.economics.lines.reduce((sum, line) => sum + (line.cogs.status === 'KNOWN' ? 0 : line.units.sold), 0),
          unreadableLines: row.view.economics.lines.filter((line) => line.revenue.status !== 'KNOWN' && line.revenue.reason !== 'TAX_NOT_READ').length,
          refundsWithoutProduct: row.view.economics.refundedOnOrder === null ? row.view.economics.unallocatedRefunds.length : 0,
        },
        returnLossUnknown: Boolean(loss && row.view.returnedUnits > 0 && (loss.returnLoss.status === 'UNKNOWN' || loss.returnLoss.status === 'INCOMPLETE')),
      });
    }
    return { rows, shipping, counts: { total: orders.rows.length, cancelled, otherCurrency, counted: rows.length }, withoutTax: orders.withoutTax === true, truncated: orders.truncated || shipping.truncated || fees.truncated };
  }

  /** What each ad platform spent in a range, as the statement counts it. A channel without an account and without spend is left out. */
  async adBills(storeId: string, range: { from: string; to: string }): Promise<Array<{ provider: AdProvider; spend: number; complete: boolean }>> {
    const store = await this.repository.storeSettings(storeId);
    if (!store) return [];
    const spend = await adSpendDays({ advertising: this.advertising, flags: this.flags }, storeId, { ...range, today: storeDate(this.now(), store.ianaTimezone), timeZone: store.ianaTimezone });
    if (spend.connectedChannels === null) return [];
    return AD_PROVIDERS.flatMap((provider) => {
      const days = [...spend.byDate.values()].flat().filter((day) => day.provider === provider);
      const amount = days.reduce((sum, day) => sum + day.amount, 0);
      return amount > 0 || spend.connectedChannels!.includes(provider) ? [{ provider, spend: amount, complete: days.every((day) => day.unavailable === 0) }] : [];
    });
  }

  /**
   * What the cash forecast needs from the statement, in one pass over the orders: each order's costs besides the product, and
   * ad spend per day. The same figures as the Money screen, so the two agree. A day with spend in another currency is null.
   */
  async cashInputs(storeId: string, range: { ordersFrom: string; adsFrom: string; to: string }, currency: string) {
    const [level, ads, store] = await Promise.all([this.orderLevel(storeId, range.ordersFrom, range.to, currency), this.advertising.dailySpend(storeId, range.adsFrom, range.to), this.repository.storeSettings(storeId)]);
    // The platform charges its VAT with the bill, whoever gets it back later.
    const vat = adVatRates(store);
    const adSpend = new Map<string, number | null>();
    for (const day of ads.days) {
      const before = adSpend.has(day.date) ? adSpend.get(day.date)! : 0;
      adSpend.set(day.date, before === null || day.unavailable > 0 ? null : before + adBill(day.amount, day.provider, vat));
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

  /**
   * The orders of a range with money, as the chosen basis counts them (AHM-273). Under DELIVERED: the orders placed in the range, and the
   * earlier ones whose parcel the courier closed in it. Every row is dated with the day its money counts, and that day is in the range.
   */
  async basisLevel(storeId: string, from: string, to: string, store: { currencyCode: string; ianaTimezone: string }, basis: RevenueBasis) {
    if (basis === 'ORDER_PLACED') {
      const level = await this.orderLevel(storeId, from, to, store.currencyCode);
      return { level: { ...level, rows: level.rows.map((row) => ({ ...row, delivery: 'ASSUMED' as OrderDelivery })) }, delivered: null };
    }
    const read = async (since: string, until: string, trips: OrderTrips) => {
      const [level, outcomes] = await Promise.all([this.orderLevel(storeId, since, until, store.currencyCode, trips), this.outcomes.orderOutcomes(storeId, { from: since, to: until, days: 1 }, trips)]);
      return { level, outcomes };
    };
    const earlierTrips = { closedIn: { from, to } };
    const [placed, earlier] = await Promise.all([read(from, to, {}), read(addDateDays(from, -DELIVERED_LOOKBACK_DAYS), addDateDays(from, -1), earlierTrips)]);
    const { connectedSince } = placed.outcomes;
    const rows = [...placed.level.rows, ...earlier.level.rows];
    const { result, counted } = await this.onDelivery(storeId, store, rows, { byOrder: new Map([...earlier.outcomes.byOrder, ...placed.outcomes.byOrder]), connectedSince }, { from, to });
    const cancelledTrips = new Set(counted.filter((r) => r.cancelled).map((r) => r.orderId));
    const { counts, shipping } = placed.level;
    return {
      level: {
        ...placed.level,
        rows: counted,
        shipping: { ...shipping, rows: [...shipping.rows, ...earlier.level.shipping.rows].filter((r) => !result.pendingIds.has(r.orderId)) },
        counts: { ...counts, cancelled: counts.cancelled + placed.level.rows.filter((r) => r.cancelled && !cancelledTrips.has(r.orderId)).length, counted: counted.filter((r) => r.delivery !== 'NOT_DELIVERED').length },
        truncated: placed.level.truncated || earlier.level.truncated || placed.outcomes.truncated || earlier.outcomes.truncated,
      },
      delivered: { ...result, courierConnected: connectedSince !== null },
    };
  }

  /** Orders with money, as the courier's word on each one counts them, each dated in `range`. */
  private async onDelivery(
    storeId: string, store: { ianaTimezone: string }, rows: Awaited<ReturnType<MoneyService['orderLevel']>>['rows'],
    { byOrder, connectedSince }: Pick<Awaited<ReturnType<CourierOutcomesService['orderOutcomes']>>, 'byOrder' | 'connectedSince'>, { from, to }: { from: string; to: string },
  ) {
    const dims = await this.repository.orderDimensions(storeId, rows.map((r) => r.orderId));
    const basisOrders: BasisOrder[] = rows.map((r) => {
      const dim = dims.get(r.orderId);
      const found = byOrder.get(r.orderId);
      const beforeCourier = connectedSince !== null && dim !== undefined && dim.createdAt < connectedSince;
      return {
        orderId: r.orderId,
        orderDate: r.date,
        money: r.money,
        fulfilled: dim?.fulfilled === true,
        shipment: found ? { verified: found.verified, eventDate: found.eventAt ? storeDate(found.eventAt, store.ianaTimezone) : null } : null,
        noShipmentExpected: connectedSince === null || beforeCourier,
        assumedBefore: beforeCourier,
        ...(r.cancelled ? { cancelled: true } : {}),
      };
    });
    const result = applyDeliveredBasis(basisOrders, { from, to });
    const original = new Map(rows.map((r) => [r.orderId, r]));
    const counted = result.orders
      .filter(({ money }) => money.date >= from && money.date <= to)
      .map(({ orderId, money, delivery }) => {
        const { taxNotRead, gaps, ...row } = original.get(orderId)!;
        // An order that is not a sale misses nothing of a sale.
        const sale = delivery !== 'NOT_DELIVERED';
        return { ...row, date: money.date, money, delivery, gaps: sale ? gaps : { unitsWithoutCost: 0, unreadableLines: 0, refundsWithoutProduct: 0 }, ...(sale && taxNotRead ? { taxNotRead } : {}) };
      });
    return { result, counted };
  }

  /**
   * One order as the profit statement counts it, for the order's own page: the same row, so the two always agree. PENDING: with the courier,
   * so it counts nowhere yet and the money is what it brings if it arrives. Null: it never counts (cancelled, a test or in another currency).
   */
  async order(storeId: string, orderId: string, placedAt: Date): Promise<{ currency: string; row: Omit<ReturnType<typeof profitAndLossOrder>, 'delivery'> & { delivery: OrderDelivery | 'PENDING' }; returnLoss: number | null } | null> {
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const day = storeDate(placedAt, store.ianaTimezone);
    const basis = await this.defaultBasis(storeId);
    const [level, outcomes] = await Promise.all([
      this.orderLevel(storeId, day, day, store.currencyCode, { orderId }),
      basis === 'DELIVERED' ? this.outcomes.orderOutcomes(storeId, { from: day, to: day, days: 1 }, { orderId }) : null,
    ]);
    const placed = level.rows[0];
    if (!placed) return null;
    const answer = (row: Omit<typeof placed, 'cancelled'>, delivery: OrderDelivery | 'PENDING') => ({
      currency: store.currencyCode,
      row: { ...profitAndLossOrder({ ...row, delivery: delivery === 'PENDING' ? 'ASSUMED' : delivery }), delivery },
      returnLoss: row.returnLossUnknown ? null : row.returnLossRecognised,
    });
    if (!outcomes) return placed.cancelled ? null : answer(placed, 'ASSUMED');
    const { result, counted } = await this.onDelivery(storeId, store, [placed], outcomes, { from: '0001-01-01', to: '9999-12-31' });
    if (counted[0]) return answer(counted[0], counted[0].delivery);
    return result.pendingIds.has(orderId) ? answer(placed, 'PENDING') : null;
  }

  /** The orders whose sale counts in a range, for a read that needs no costs. The same orders as `basisLevel`. Null: every order placed in the range. */
  async saleIds(storeId: string, from: string, to: string, timeZone: string): Promise<string[] | null> {
    if ((await this.defaultBasis(storeId)) === 'ORDER_PLACED') return null;
    return (await this.courierOrders(storeId, from, to, timeZone)).counted;
  }

  /** The orders a range counts with a courier, and the ones that closed in it without a delivery, as `applyDeliveredBasis` dates them. */
  private async courierOrders(storeId: string, from: string, to: string, timeZone: string) {
    const [placed, earlier] = await Promise.all([
      this.outcomes.orderOutcomes(storeId, { from, to, days: 1 }),
      this.outcomes.orderOutcomes(storeId, { from: addDateDays(from, -DELIVERED_LOOKBACK_DAYS), to: addDateDays(from, -1), days: 1 }, { closedIn: { from, to } }),
    ]);
    const { instantFrom, instantTo } = dateWindow(from, to, timeZone);
    const before = placed.connectedSince !== null && placed.connectedSince > instantFrom ? await this.repository.orderIdsBefore(storeId, instantFrom, instantTo, placed.connectedSince) : [];
    const closed = [...placed.byOrder, ...earlier.byOrder].filter(([id, { verified, eventAt }]) => {
      if (verified === null) return false;
      if (eventAt === null) return placed.byOrder.has(id);
      const day = storeDate(eventAt, timeZone);
      return day >= from && day <= to;
    });
    const ids = (delivered: boolean) => closed.filter(([, { verified }]) => (verified === 'DELIVERED') === delivered).map(([id]) => id);
    return { counted: [...ids(true), ...before.filter((id) => (placed.byOrder.get(id)?.verified ?? null) === null)], notDelivered: ids(false), placed: placed.byOrder };
  }

  /** `saleIds` with the orders it leaves out, for a reader that sums order lines itself: the Products list, products with ads, returns by product. */
  async courierSales(storeId: string, from: string, to: string): Promise<CourierSales | null> {
    if ((await this.defaultBasis(storeId)) === 'ORDER_PLACED') return null;
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const read = await this.courierOrders(storeId, from, to, store.ianaTimezone);
    const { instantFrom, instantTo } = dateWindow(from, to, store.ianaTimezone);
    const placed = await this.repository.orderIdsBefore(storeId, instantFrom, instantTo, new Date(instantTo.getTime() + 1));
    const counted = new Set(read.counted);
    const waiting = placed.filter((id) => !counted.has(id) && (read.placed.get(id)?.verified ?? null) === null);
    return { counted: read.counted, notDelivered: read.notDelivered, waiting, oldest: await this.repository.oldestOrderAt(storeId, read.counted) };
  }

  /**
   * The orders placed in a range that count as sales, each on the day it was placed: for questions about buyers, not about money by day. With a
   * courier the refused and returned ones, and the ones still on their way, are left out and counted.
   */
  async salesPlaced(storeId: string, from: string, to: string, currency: string) {
    if ((await this.defaultBasis(storeId)) === 'ORDER_PLACED') return { ...(await this.orderLevel(storeId, from, to, currency)), leftOut: null };
    const [level, outcomes] = await Promise.all([this.orderLevel(storeId, from, to, currency), this.outcomes.orderOutcomes(storeId, { from, to, days: 1 })]);
    const dims = await this.repository.orderDimensions(storeId, level.rows.map((r) => r.orderId));
    const leftOut = { pending: 0, notDelivered: 0 };
    const rows = level.rows.filter((r) => {
      const verified = outcomes.byOrder.get(r.orderId)?.verified ?? null;
      const createdAt = dims.get(r.orderId)?.createdAt;
      if (verified === 'DELIVERED' || (verified === null && outcomes.connectedSince !== null && createdAt !== undefined && createdAt < outcomes.connectedSince)) return true;
      leftOut[verified === null ? 'pending' : 'notDelivered'] += 1;
      return false;
    });
    return { ...level, rows, truncated: level.truncated || outcomes.truncated, leftOut };
  }

  /** Everything the statement needs for one store-local date range. */
  private async gather(storeId: string, from: string, to: string, store: { currencyCode: string; ianaTimezone: string } & StoreAdVat, basis: RevenueBasis) {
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

    const fixedNotConverted = operating.unavailable.filter((u) => u.kind === 'FIXED').length;
    const notConverted = { fixed: fixedNotConverted, oneOff: operating.unavailable.length - fixedNotConverted };

    if (adChannels) quality.push(...adFreshnessNotes(adChannels, from, to));
    if (cancelled > 0) quality.push({ code: 'ORDERS_CANCELLED_EXCLUDED', severity: 'INFO', message: 'Cancelled orders are left out of every line.', count: cancelled });
    if (otherCurrency > 0) quality.push({ code: 'ORDERS_OTHER_CURRENCY', severity: 'WARNING', message: 'Orders in another currency are not converted and are left out of every amount.', count: otherCurrency });
    if (level.truncated) quality.push({ code: 'ORDERS_TRUNCATED', severity: 'WARNING', message: 'The period has more orders than one statement reads. Pick a shorter period.' });
    // Said wherever the number is shown: it is the store's own statement, not something anyone checked.
    const returnsBySetting = level.rows.filter((r) => 'bySetting' in r && r.bySetting).length;
    if (returnsBySetting > 0) quality.push({ code: 'RETURNS_BY_SETTING', severity: 'INFO', message: `${returnsBySetting} returned ${returnsBySetting === 1 ? 'order counts' : 'orders count'} as back in stock by your setting.`, count: returnsBySetting });
    const taxNotRead = level.rows.filter((r) => 'taxNotRead' in r && r.taxNotRead).length;
    if (taxNotRead > 0) quality.push({ code: 'TAX_NOT_READ', severity: 'WARNING', message: 'The tax in the prices of these orders is not read from Shopify yet, so their sales or shipping without tax are Unknown. Reading the order history again fixes it.', count: taxNotRead });
    if (delivered && delivered.pending.orders > 0) quality.push({ code: 'PENDING_DELIVERY', severity: 'INFO', message: 'These orders are not delivered yet, so they are not revenue. They are listed under Pending delivery.', count: delivered.pending.orders });
    if (delivered && delivered.counted.withoutDeliveryDate > 0) quality.push({ code: 'DELIVERY_DATE_MISSING', severity: 'WARNING', message: 'The courier confirmed these deliveries without a date, so they are counted on the day the order was placed.', count: delivered.counted.withoutDeliveryDate });
    if (ads.blocked) quality.push({ code: 'AD_SPEND_UNAVAILABLE', severity: 'WARNING', message: 'Ad spend could not be read for this plan until an ad channel is chosen, so it is Unknown, not zero.' });
    if (returnLoss.pending !== 0) quality.push({ code: 'RETURN_LOSS_PENDING', severity: 'INFO', message: 'Some return-loss costs are recorded but not confirmed yet. They are shown apart and not in net profit.' });
    return { notConverted, moneyOrders, days, ads, adChannels, noAdChannels: spend.noAdChannels, connectedChannels: spend.connectedChannels, adVat: adVatCostRates(store), shipping, quality, counts, returnsBySetting, withoutTax: level.withoutTax, pendingReturnLoss: returnLoss.pending, delivered, expenses: operating.expenses, rows: level.rows, truncated: level.truncated, taxNotRead, basis };
  }

  /** `VatInSales` of a period's sales. A parcel that came back is no sale. */
  private async vatInSales(storeId: string, current: { withoutTax: boolean; rows: Array<{ orderId: string; delivery: OrderDelivery }> }): Promise<VatInSales | null> {
    if (current.withoutTax) return null;
    const vat = await this.repository.vatInPrices(storeId, current.rows.filter((row) => row.delivery !== 'NOT_DELIVERED').map((row) => row.orderId));
    return vat.amount > 0 ? vat : null;
  }

  /**
   * One store-local period as the statement counts it, with what a screen needs to say what is missing (AHM-325). The profit and
   * loss page is this answer in another order: there is no second calculation.
   */
  async period(storeId: string, from: string, to: string, store: { currencyCode: string; ianaTimezone: string }) {
    const current = await this.gather(storeId, from, to, store, await this.defaultBasis(storeId));
    const { total } = buildMoneyStatement({ from, to, groupBy: 'month', orders: current.moneyOrders, days: current.days, noAdChannels: current.noAdChannels, connectedChannels: current.connectedChannels, withoutTax: current.withoutTax, adVat: current.adVat });
    const vatInSales = await this.vatInSales(storeId, current);
    if (vatInSales) current.quality.push(vatInSalesNote(vatInSales, store.currencyCode));
    return { ...current, vatInSales, total: withExpenses(total, current.expenses) };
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

  /** The store-local day of the first order Metrico knows of the store. Null without orders. */
  async firstOrderDay(storeId: string): Promise<string | null> {
    const [first, store] = await Promise.all([this.repository.firstOrderAt(storeId), this.repository.storeSettings(storeId)]);
    return first !== null && store ? storeDate(first, store.ianaTimezone) : null;
  }

  /**
   * The period to compare with. Null for last year when the store's first known order is later than its first day: sales Metrico never
   * read are not zero sales.
   */
  async comparisonPeriod(storeId: string, from: string, to: string, timeZone: string, compareWith: CompareWith = 'previous'): Promise<{ from: string; to: string } | null> {
    const range = comparisonRange(from, to, compareWith);
    if (compareWith === 'previous') return range;
    const first = await this.repository.firstOrderAt(storeId);
    return first !== null && storeDate(first, timeZone) <= range.from ? range : null;
  }

  /** What the courier closed on each day of a period and of the one it is compared with. A day before the courier was connected, and before the first parcel it told us about, is not known. */
  private async courierDays(
    storeId: string, store: { currencyCode: string; ianaTimezone: string },
    ...[current, previous]: [CourierPeriod, CourierPeriod | null]
  ): Promise<{ current: CourierDays; previous: CourierDays | null }> {
    const dayOf = (at: Date) => storeDate(at, store.ianaTimezone);
    const since = await this.outcomes.connectedSince(storeId);
    const readFrom = [...(since ? [dayOf(since)] : []), ...[...current.rows, ...(previous?.rows ?? [])].flatMap((row) => (row.at ? [dayOf(row.at)] : []))].sort()[0] ?? null;
    const daysOf = ({ from, to, rows }: CourierPeriod): CourierDays => ({ dates: dayKeys(from, to), byDay: courierCashByDay(rows, store.currencyCode, dayOf), readFrom });
    return { current: daysOf(current), previous: previous && daysOf(previous) };
  }

  async read(storeId: string, query: MoneyReadQuery) {
    const basis: RevenueBasis = query.basis ?? (await this.defaultBasis(storeId));
    const unavailable = BASIS_UNAVAILABLE[basis];
    if (unavailable) throw new AppError(`Revenue cannot be counted by ${basis} yet. ${unavailable}`, 409, 'MONEY_BASIS_UNAVAILABLE');
    const { store, from, to } = await this.resolveRange(storeId, query);

    const current = await this.gather(storeId, from, to, store, basis);
    const { noAdChannels, connectedChannels } = current;
    const { buckets, total } = buildMoneyStatement({ from, to, groupBy: query.groupBy, orders: current.moneyOrders, days: current.days, noAdChannels, connectedChannels, withoutTax: current.withoutTax, adVat: current.adVat });
    total.costs.returnLoss.pendingAmount = current.pendingReturnLoss;
    total.costs.returnLoss.notes.push(...current.quality.filter((item) => item.code === 'RETURNS_BY_SETTING').map((item) => item.message));
    const dayBuckets =
      query.groupBy === 'day'
        ? buckets
        : buildMoneyStatement({ from, to, groupBy: 'day', orders: current.moneyOrders, days: current.days, noAdChannels, connectedChannels, withoutTax: current.withoutTax, adVat: current.adVat }).buckets;
    let previousForMetrics: { total: Statement; days: Array<{ from: string; statement: Statement }>; hasData: boolean } | null = null;
    let previousCourier: ReturnType<typeof courierCash> | null = null;
    let previousCourierRows: Awaited<ReturnType<BusinessPerformanceRepository['courierCash']>> | null = null;

    let comparison: { range: { from: string; to: string }; total: StatementWithExpenses; changes: Record<string, { absolute: number; percent: number | null } | null>; why: string[] } | null = null;
    const compared = query.compare ? await this.comparisonPeriod(storeId, from, to, store.ianaTimezone, query.compareWith) : null;
    if (query.compare && !compared) current.quality.push(COMPARISON_NOT_COVERED);
    const vatInSales = await this.vatInSales(storeId, current);
    if (vatInSales) current.quality.unshift(vatInSalesNote(vatInSales, store.currencyCode));
    if (compared) {
      const { from: prevFrom, to: prevTo } = compared;
      const firstDay = await this.firstOrderDay(storeId);
      // A quiet first day or two is normal in a small shop.
      if (firstDay !== null && firstDay > addDateDays(prevFrom, 2) && firstDay <= prevTo) current.quality.push(comparisonPartlyCovered(firstDay));
      const previous = await this.gather(storeId, prevFrom, prevTo, store, basis);
      const prevBuilt = buildMoneyStatement({ from: prevFrom, to: prevTo, groupBy: 'day', orders: previous.moneyOrders, days: previous.days, noAdChannels: previous.noAdChannels, withoutTax: previous.withoutTax, adVat: previous.adVat });
      const prevTotal = prevBuilt.total;
      if (current.shipping.courierConnected) {
        const prevWindow = dateWindow(prevFrom, prevTo, store.ianaTimezone);
        previousCourierRows = await this.repository.courierCash(storeId, prevWindow.instantFrom, prevWindow.instantTo);
        previousCourier = courierCash(previousCourierRows, store.currencyCode);
      }
      previousForMetrics = { total: prevTotal, days: prevBuilt.buckets.map((b) => ({ from: b.from, statement: b.statement })), hasData: previous.moneyOrders.length > 0 };
      comparison = {
        range: { from: prevFrom, to: prevTo },
        total: withExpenses(prevTotal, previous.expenses),
        changes: Object.fromEntries(COMPARED.map(([key, pick]) => [key, lineChange(pick(total), pick(prevTotal))])),
        /** What moved net profit, largest first, in plain words. With a cost missing it says so and gives the parts that are known. Empty when nothing moved. */
        why: profitWhy(total, prevTotal, store.currencyCode, query.compareWith),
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
    const courierDays = courierConnected ? await this.courierDays(storeId, store, { from, to, rows: courierRows }, compared && previousCourierRows && { ...compared, rows: previousCourierRows }) : null;
    const onDelivered = basis !== 'ORDER_PLACED';
    const deliveredAssumed = onDelivered && (current.delivered?.counted.assumed ?? 0) > 0;
    const deliveredConfirmed = onDelivered && (current.delivered?.counted.courierConfirmed ?? 0) > 0;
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
        derived: 'netProfit = netRevenue + shippingCharged - cogs - shippingCost - paymentFees - returnLoss - otherCosts - adSpend - adVat - fixedCosts - oneOffExpenses',
        unknown: 'A missing input is Unknown: the line has amount null and a state of PARTIAL or UNKNOWN. knownAmount adds only what is known.',
      },
      courier: {
        connected: courierConnected,
        mode: (!courierConnected ? 'NO_COURIER' : onDelivered ? 'COURIER_CONFIRMED' : 'COURIER_CONNECTED_OUTCOMES_PENDING') as 'COURIER_CONFIRMED' | 'COURIER_CONNECTED_OUTCOMES_PENDING' | 'NO_COURIER',
        lineModes: {
          revenue: onDelivered ? (deliveredConfirmed && deliveredAssumed ? 'DELIVERED_MIXED' : deliveredConfirmed ? 'DELIVERED_COURIER_CONFIRMED' : 'DELIVERED_ASSUMED') : 'ASSUMED_AT_ORDER_CREATION',
          shippingCost: [...new Set(current.shipping.rows.map((r) => r.source))].sort(),
          paymentFees: 'ACTUAL_OR_ESTIMATED_PER_ORDER',
        },
        refusedOrderLosses: {
          state: courierConnected && onDelivered ? ('INCLUDED' as const) : ('NOT_AVAILABLE' as const),
          message: !courierConnected
            ? 'Connect a courier to see this.'
            : onDelivered
              ? 'Refused parcels are not sales. What the courier charged for them is in shipping cost and returns.'
              : 'Sales are counted when the order is placed, so refused parcels are still in them. Count them when delivered to leave those out.',
        },
      },
      orders: current.counts,
      /** Per ad channel, the last day whose spend is known. A day after it in the daily list is not a day without spend. Null while the store's `ad-spend-freshness` flag is off. */
      adChannels: current.adChannels,
      moneyFlow,
      /** Each period with its own total costs, so no screen adds the parts up again. Null when a part is Unknown; `knownTotalCosts` is then the part that is known. */
      buckets: buckets.map((bucket) => ({ ...bucket, totalCosts: totalCostsOf(bucket.statement), knownTotalCosts: knownTotalCostsOf(bucket.statement) })),
      total: withExpenses(total, current.expenses),
      comparison,
      /** Every line in the shared metric shape (AHM-315): previous period, change, goodWhen, daily series and share. */
      metrics: {
        ...buildMoneyMetrics({
          current: { total, days: dayBuckets.map((b) => ({ from: b.from, statement: b.statement })) },
          previous: previousForMetrics,
          revenueState: onDelivered && deliveredConfirmed && !deliveredAssumed ? 'COURIER_CONFIRMED' : 'ASSUMED',
          deliveredBasis: onDelivered,
          missing: missingOfLines({
            from, to, total, gaps: profitAndLossGaps(current.rows, current.taxNotRead), truncated: current.truncated,
            adsBlocked: current.ads.blocked !== null, adChannels: current.adChannels, notConverted: current.notConverted,
          }),
        }),
        // Courier cash cards exist only with a courier connected; without one the screen shows the connect-a-courier state.
        ...(moneyFlow.courier?.connected ? buildCourierMetrics(moneyFlow.courier, previousCourier, courierDays) : {}),
      },
      dataQuality: current.quality,
    };
  }
}

export const moneyService = new MoneyService();
