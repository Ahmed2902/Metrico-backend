import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { storeDate } from '../../lib/store-dates.js';
import { expenseReadService, EXPENSES_FLAG, minorDigits, operatingCostService, returnsService, type ExpenseReadService, type OperatingCostService, type ReturnsService } from '../costs/index.js';
import { featureFlagService, lineRuleOf } from '../feature-flags/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { closingChanges, MONTH_CLOSING_FLAG, sameRules, type ClosedFigures, type PendingOrders, type PnlVersions } from './month-closing.js';
import { MonthClosingRepository, type ClosedMonth } from './month-closing.repository.js';
import { buildMoneyStatement } from './money-statement.js';
import { moneyService, type MoneyService } from './money.service.js';
import { orderTotals, PNL_ORDER_FILTERS, PNL_ORDER_SORTS, profitAndLossMonths, profitAndLossOrder, selectOrders } from './profit-and-loss-pages.js';
import type { RevenueBasis } from './revenue-basis.js';
import { capDetail, compareProfitAndLoss, monthRanges, profitAndLossDetail, PROFIT_AND_LOSS_CONTRACT_VERSION, profitAndLossFigures, type PnlFigure } from './profit-and-loss.js';

export const PROFIT_AND_LOSS_FLAG = 'profit-and-loss';

export const profitAndLossKeySchema = z.object({ key: z.string().min(1).max(80) });

export const monthSchema = z.string().regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-03');
/** `figures=now`: a closed month worked out again, instead of its figures as they were closed. */
export const profitAndLossQuerySchema = z.object({ month: monthSchema.optional(), figures: z.enum(['closed', 'now']).optional() });

export const PNL_MAX_MONTHS = 12;
const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
const monthAt = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
/** `to`: the current month when left out. `from`: five months before it. */
export const profitAndLossMonthsQuerySchema = z.object({ from: monthSchema.optional(), to: monthSchema.optional() });

export const profitAndLossOrdersQuerySchema = z.object({
  month: monthSchema.optional(),
  show: z.enum(PNL_ORDER_FILTERS).default('all'),
  sort: z.enum(PNL_ORDER_SORTS).default('date'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * The monthly profit and loss (AHM-325, docs/PROFIT_AND_LOSS.md). Two reads of the Money statement; nothing is written. A month the
 * merchant closed is shown as it was closed (docs/MONTH_CLOSING.md).
 */
export class ProfitAndLossService {
  constructor(
    private readonly money: Pick<MoneyService, 'period' | 'basisLevel' | 'defaultBasis'> = moneyService,
    private readonly operating: Pick<OperatingCostService, 'groups' | 'groupItems'> = operatingCostService,
    private readonly expenses: Pick<ExpenseReadService, 'cashOnly'> = expenseReadService,
    private readonly repository: Pick<BusinessPerformanceRepository, 'storeSettings' | 'firstOrderAt' | 'orderNames'> = new BusinessPerformanceRepository(),
    private readonly flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService,
    private readonly lineRule: typeof lineRuleOf = lineRuleOf,
    private readonly now: () => Date = () => new Date(),
    private readonly returns: Pick<ReturnsService, 'oldestOpenReturns'> = returnsService,
    private readonly closings: Pick<MonthClosingRepository, 'inForce'> = new MonthClosingRepository(),
  ) {}

  /** The switch, the store and the month asked for, refused outside the months the store has. */
  private async scope(storeId: string, query: z.infer<typeof profitAndLossQuerySchema>) {
    if (!(await this.flags.isEnabledOrThrow(storeId, PROFIT_AND_LOSS_FLAG)))
      throw new AppError('The profit and loss page is not switched on for this store', 404, 'PROFIT_AND_LOSS_NOT_ENABLED');
    const store = await this.repository.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const today = storeDate(this.now(), store.ianaTimezone);
    const currentMonth = today.slice(0, 7);
    const first = await this.repository.firstOrderAt(storeId);
    const firstMonth = first ? storeDate(first, store.ianaTimezone).slice(0, 7) : currentMonth;
    const month = query.month ?? currentMonth;
    if (month < firstMonth || month > currentMonth)
      throw new AppError(`Pick a month from ${firstMonth} to ${currentMonth}`, 400, 'PROFIT_AND_LOSS_BAD_MONTH');
    return { store, today, currentMonth, firstMonth, month };
  }

  /** The first and the current month of the store. */
  async range(storeId: string) {
    const { firstMonth, currentMonth } = await this.scope(storeId, {});
    return { firstMonth, currentMonth };
  }

  /** The closed ones of these months. One closed in a currency the store no longer has cannot stand beside the others. */
  private async closed(storeId: string, months: string[], currency: string): Promise<Map<string, ClosedMonth>> {
    if (!(await this.flags.isEnabledOrThrow(storeId, MONTH_CLOSING_FLAG))) return new Map();
    const found = await this.closings.inForce(storeId, months);
    return new Map([...found].filter(([, row]) => row.currencyCode === currency));
  }

  private async versions(storeId: string): Promise<PnlVersions> {
    const [rule, expenses, freshness, basis] = await Promise.all([this.lineRule(storeId), this.flags.isEnabledOrThrow(storeId, EXPENSES_FLAG), this.flags.isEnabledOrThrow(storeId, 'ad-spend-freshness'), this.money.defaultBasis(storeId)]);
    return { contract: PROFIT_AND_LOSS_CONTRACT_VERSION, orderDiscountNet: rule.discountNet, salesWithoutTax: rule.withoutTax, adSpendFreshness: freshness, expenses, courierProfit: basis === 'DELIVERED' };
  }

  /** One month worked out now, whether it is closed or not: what closing a month keeps. */
  async live(storeId: string, query: { month: string }) {
    const { store, today, month } = await this.scope(storeId, query);
    const { range, complete } = monthRanges(month, today);
    const [current, versions] = await Promise.all([this.month(storeId, month, range, today, store), this.versions(storeId)]);
    return { currency: store.currencyCode, timezone: store.ianaTimezone, range, complete, figures: figuresOf(current, versions) };
  }

  /** What one line is made of. Totals have no detail. */
  async detail(storeId: string, key: string, query: z.infer<typeof profitAndLossQuerySchema>) {
    const { store, today, month } = await this.scope(storeId, query);
    const { range } = monthRanges(month, today);
    const period = await this.money.period(storeId, range.from, range.to, store);
    const days = buildMoneyStatement({ ...range, groupBy: 'day', orders: period.moneyOrders, days: period.days, noAdChannels: period.noAdChannels, connectedChannels: period.connectedChannels, withoutTax: period.withoutTax }).buckets;
    let detail = profitAndLossDetail(key, { total: period.total, days, orders: period.moneyOrders });
    if (key.startsWith('expense:')) {
      const items = await this.operating.groupItems(storeId, range, key.slice('expense:'.length));
      if (items.length > 0) detail = { by: 'expense', rows: items.map((item) => ({ id: item.id, label: item.name, amount: item.amount, days: item.days,
        // A cost of which only some payments could be converted keeps what is known, as its line does.
        ...(item.amount !== null ? { state: 'KNOWN' as const } : item.knownAmount === 0 ? { state: 'UNKNOWN' as const } : { state: 'PARTIAL' as const, knownAmount: item.knownAmount }),
      })) };
    }
    // The rows are always of now; the line of a closed month is not. The answer says both.
    const closing = (await this.closed(storeId, [month], store.currencyCode)).get(month);
    const closedLine = closing?.figures.lines.find((line) => line.key === key && line.kind === 'LINE');
    if (!detail && closedLine) detail = { by: key.startsWith('ads:') ? 'day' : 'expense', rows: [] };
    if (!detail) throw new AppError('This line has no detail', 404, 'PROFIT_AND_LOSS_NO_DETAIL');
    // Ads and expenses are not read from the orders, so too many orders does not cut them.
    const cut = period.truncated && !key.startsWith('ads:') && !key.startsWith('expense:');
    const known = !cut && detail.rows.every((row) => row.amount !== null);
    return {
      key,
      month,
      currency: store.currencyCode,
      by: detail.by,
      // A part of the orders is not the month: no rows rather than a part that looks like all of it.
      rows: cut ? [] : capDetail(detail.rows),
      total: known ? Math.round(detail.rows.reduce((sum, row) => sum + row.amount!, 0) * 1_000_000) / 1_000_000 : null,
      closed: closing ? { amount: closedLine ? closedLine.amount : 0, state: closedLine?.state ?? ('KNOWN' as const) } : null,
      ...(key === 'returnLosses' ? await this.returns.oldestOpenReturns(storeId, range, 100) : {}),
    };
  }

  async read(storeId: string, query: z.infer<typeof profitAndLossQuerySchema>) {
    const { store, today, currentMonth, firstMonth, month } = await this.scope(storeId, query);

    const { range, complete, previousMonth, previousRange } = monthRanges(month, today);
    const closings = query.figures === 'now' ? new Map<string, ClosedMonth>() : await this.closed(storeId, [month, previousMonth], store.currencyCode);
    const closing = closings.get(month);
    // The running month stands beside the same days of the month before, which are not the closed month.
    const wholeBefore = previousRange.to === monthRanges(previousMonth, today).range.to;
    const closedBefore = wholeBefore ? closings.get(previousMonth) : undefined;
    const [current, before, versions] = await Promise.all([
      this.month(storeId, month, range, today, store),
      closedBefore || previousMonth < firstMonth ? null : this.month(storeId, previousMonth, previousRange, today, store),
      this.versions(storeId),
    ]);
    const now = figuresOf(current, versions);
    const shown = closing?.figures ?? now;
    const previous = closedBefore?.figures.lines ?? before?.lines ?? null;
    // Figures of different rules stand beside each other without a change between them.
    const comparable = previous === null || sameRules(shown.versions, closedBefore?.figures.versions ?? versions);
    const changes = closing ? closingChanges(closing.figures.lines, now.lines, 10 ** minorDigits(store.currencyCode)) : [];
    return {
      month,
      currency: store.currencyCode,
      timezone: store.ianaTimezone,
      firstMonth,
      currentMonth,
      range,
      complete,
      previousRange,
      /** The month before is closed too, and its column is its closed figures. */
      previousClosed: closedBefore !== undefined,
      comparison: comparable ? ('SAME_RULES' as const) : ('RULES_CHANGED' as const),
      /** Null: the month is not closed, and every figure is of now. */
      closing: closing
        ? { version: closing.version, closedAt: closing.closedAt.toISOString(), acceptedMissing: closing.acceptedMissing, rulesChanged: !sameRules(closing.figures.versions, versions), changes }
        : null,
      revenue: shown.revenue,
      orders: shown.orders,
      versions: shown.versions,
      lines: compareProfitAndLoss(shown.lines, previous).map((line) => (comparable ? line : { ...line, change: null, changePercent: null })),
      dataQuality: shown.dataQuality,
    };
  }

  /** Up to twelve months beside each other, each one the statement of that month. */
  async months(storeId: string, query: z.infer<typeof profitAndLossMonthsQuerySchema>) {
    const { store, today, currentMonth, firstMonth, month: to } = await this.scope(storeId, { month: query.to });
    const last = monthIndex(to);
    const asked = query.from ? monthIndex(query.from) : last - 5;
    if (asked > last) throw new AppError('The first month must not be after the last one', 400, 'PROFIT_AND_LOSS_BAD_MONTH');
    if (last - asked >= PNL_MAX_MONTHS) throw new AppError(`Pick at most ${PNL_MAX_MONTHS} months`, 400, 'PROFIT_AND_LOSS_TOO_MANY_MONTHS');
    // The months before the store's first order are left out, not shown as months without sales.
    const list = Array.from({ length: last - Math.max(asked, monthIndex(firstMonth)) + 1 }, (_, i) => monthAt(Math.max(asked, monthIndex(firstMonth)) + i));
    const [closings, versions] = await Promise.all([this.closed(storeId, list, store.currencyCode), this.versions(storeId)]);
    type Revenue = ClosedFigures['revenue'];
    const read = new Map([...closings].map(([month, row]) => [month, { lines: row.figures.lines, orders: row.figures.orders.counted, revenue: row.figures.revenue as Revenue }]));
    const open = list.filter((month) => !closings.has(month));
    // Two at a time: a year must not take every database connection.
    for (let i = 0; i < open.length; i += 2)
      await Promise.all(open.slice(i, i + 2).map(async (month) => {
        const { lines, counts, revenue } = await this.month(storeId, month, monthRanges(month, today).range, today, store);
        read.set(month, { lines, orders: counts.counted, revenue });
      }));
    const rules = [...[...closings.values()].map((row) => row.figures.versions), ...(open.length > 0 ? [versions] : [])];
    return {
      currency: store.currencyCode,
      timezone: store.ianaTimezone,
      firstMonth,
      currentMonth,
      months: list.map((month) => {
        const { range, complete } = monthRanges(month, today);
        return { month, range, complete, closed: closings.has(month), orders: read.get(month)!.orders, pending: read.get(month)!.revenue.pending ?? null };
      }),
      revenue: { basis: versions.courierProfit ? ('DELIVERED' as const) : ('ORDER_PLACED' as const), assumed: list.some((month) => read.get(month)!.revenue.assumed) },
      /** Months were worked out with different rules, for example one closed before VAT was taken off. */
      rulesDiffer: rules.some((rule) => !sameRules(rule, rules[0]!)),
      lines: profitAndLossMonths(list.map((month) => read.get(month)!.lines)),
    };
  }

  /** Every order the month counts, each with its own part of the lines, so the statement can be checked order by order. */
  async orders(storeId: string, query: z.infer<typeof profitAndLossOrdersQuerySchema>) {
    const { all, ...answer } = await this.orderList(storeId, query);
    const page = all.slice((query.page - 1) * query.limit, query.page * query.limit);
    return {
      ...answer,
      pagination: { page: query.page, limit: query.limit, total: all.length, pages: Math.ceil(all.length / query.limit) },
      orders: await this.named(storeId, page),
    };
  }

  /** The same list, whole, for the file. */
  async allOrders(storeId: string, query: z.infer<typeof profitAndLossOrdersQuerySchema>) {
    const { all, truncated } = await this.orderList(storeId, query);
    if (truncated) throw new AppError('This month has more orders than one read allows', 413, 'PROFIT_AND_LOSS_TOO_MANY_ORDERS');
    return this.named(storeId, all);
  }

  private async orderList(storeId: string, query: z.infer<typeof profitAndLossOrdersQuerySchema>) {
    const { store, today, currentMonth, firstMonth, month } = await this.scope(storeId, query);
    const { range, complete } = monthRanges(month, today);
    const basis = await this.money.defaultBasis(storeId);
    const [{ level, delivered }, closings] = await Promise.all([this.money.basisLevel(storeId, range.from, range.to, store, basis), this.closed(storeId, [month], store.currencyCode)]);
    const every = level.truncated ? [] : level.rows.map(profitAndLossOrder);
    return {
      month, currency: store.currencyCode, timezone: store.ianaTimezone, firstMonth, currentMonth, range, complete,
      /** The orders are always as they are now, so in a closed month they can differ from its statement. */
      closed: closings.has(month),
      revenue: revenueOf(basis, delivered, level.shipping.courierConnected),
      /** More orders than one read allows: no list, rather than a part that looks like all of it. */
      truncated: level.truncated,
      counts: {
        ...level.counts,
        notDelivered: every.filter((o) => o.delivery === 'NOT_DELIVERED').length,
        missing: every.filter((o) => o.missing.length > 0 || o.returnNotChecked).length,
        loss: every.filter((o) => o.amounts.profit != null && o.amounts.profit < 0).length,
        refunded: every.filter((o) => o.amounts.refunds !== 0).length,
      },
      /** Of the whole month, whatever is shown: each one equals its line on the statement. */
      totals: level.truncated ? null : orderTotals(every),
      all: selectOrders(every, query),
    };
  }

  private async named<T extends { orderId: string }>(storeId: string, orders: T[]) {
    const names = await this.repository.orderNames(storeId, orders.map((o) => o.orderId));
    return orders.map((order) => ({ ...order, name: names.get(order.orderId) ?? null }));
  }

  private async month(storeId: string, month: string, range: { from: string; to: string }, today: string, store: { currencyCode: string; ianaTimezone: string }) {
    const unit = 10 ** minorDigits(store.currencyCode);
    const [period, groups, cashOnly] = await Promise.all([
      this.money.period(storeId, range.from, range.to, store),
      this.operating.groups(storeId, range),
      this.expenses.cashOnly(storeId, range, { currency: store.currencyCode, today, unit }),
    ]);
    const orders = period.rows;
    const count = (pick: (row: (typeof orders)[number]) => number) => orders.reduce((sum, row) => sum + pick(row), 0);
    const incomplete = (...measures: Array<{ known: number; total: number }>) => (measures.some((m) => m.total === 0 || m.known < m.total) ? 1 : 0);
    const lines: PnlFigure[] = profitAndLossFigures({
      month,
      to: range.to,
      total: period.total,
      groups,
      cashOnly,
      gaps: {
        unitsWithoutCost: count((r) => r.gaps.unitsWithoutCost),
        ordersWithoutFee: count((r) => incomplete({ known: r.money.paymentFeesActual.known + r.money.paymentFeesEstimated.known, total: r.money.paymentFeesActual.total + r.money.paymentFeesEstimated.total })),
        ordersWithoutShippingCost: count((r) => incomplete(r.money.shippingCost)),
        returnedOrdersNotChecked: count((r) => (r.returnLossUnknown ? 1 : 0)),
        refundsWithoutProduct: count((r) => r.gaps.refundsWithoutProduct),
        unreadableLines: count((r) => r.gaps.unreadableLines),
        ordersTaxNotRead: period.taxNotRead,
      },
      truncated: period.truncated,
      adsBlocked: period.ads.blocked !== null,
      adChannels: period.adChannels,
      pendingReturnLoss: period.pendingReturnLoss,
      returnsBySetting: period.returnsBySetting,
      vatInSales: period.vatInSales,
    });
    return { lines, counts: period.counts, quality: period.quality, revenue: revenueOf(period.basis, period.delivered, period.shipping.courierConnected) };
  }
}

/** How the sales of a month are counted, in words, with what is still on its way. */
function revenueOf(basis: RevenueBasis, delivered: { pending: PendingOrders; counted: { assumed: number } } | null, courierConnected: boolean): ClosedFigures['revenue'] {
  if (delivered)
    return {
      basis,
      assumed: delivered.counted.assumed > 0,
      note: `Sales are counted on the day the courier delivers the order.${delivered.counted.assumed > 0 ? ' Orders from before the courier was connected are assumed on the day they were placed.' : ''} Refused parcels are not sales, and what the courier charged for them is a cost.`,
      pending: delivered.pending,
    };
  return {
    basis,
    assumed: true,
    note: courierConnected
      ? 'Sales are counted when the order is placed. Courier outcomes do not feed this page, so they are assumed.'
      : 'Sales are assumed when the order is placed. No courier is connected to confirm delivery.',
    pending: null,
  };
}

/** The parts of a statement that closing a month keeps. */
function figuresOf(month: { lines: PnlFigure[]; counts: { counted: number; cancelled: number; otherCurrency: number }; quality: unknown[]; revenue: ClosedFigures['revenue'] }, versions: PnlVersions): ClosedFigures {
  return {
    lines: month.lines,
    orders: { counted: month.counts.counted, cancelled: month.counts.cancelled, otherCurrency: month.counts.otherCurrency },
    revenue: month.revenue,
    versions,
    dataQuality: month.quality,
  };
}

export const profitAndLossService = new ProfitAndLossService();
