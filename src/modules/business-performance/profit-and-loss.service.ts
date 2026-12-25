import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { storeDate } from '../../lib/store-dates.js';
import { expenseReadService, EXPENSES_FLAG, minorDigits, operatingCostService, returnsService, type ExpenseReadService, type OperatingCostService, type ReturnsService } from '../costs/index.js';
import { featureFlagService, lineRuleOf } from '../feature-flags/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { buildMoneyStatement } from './money-statement.js';
import { moneyService, type MoneyService } from './money.service.js';
import { orderTotals, PNL_ORDER_FILTERS, PNL_ORDER_SORTS, profitAndLossMonths, profitAndLossOrder, selectOrders } from './profit-and-loss-pages.js';
import { capDetail, compareProfitAndLoss, monthRanges, profitAndLossDetail, PROFIT_AND_LOSS_CONTRACT_VERSION, profitAndLossFigures, type PnlFigure } from './profit-and-loss.js';

export const PROFIT_AND_LOSS_FLAG = 'profit-and-loss';

export const profitAndLossKeySchema = z.object({ key: z.string().min(1).max(80) });

const monthSchema = z.string().regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-03');
export const profitAndLossQuerySchema = z.object({ month: monthSchema.optional() });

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

/** The monthly profit and loss (AHM-325, docs/PROFIT_AND_LOSS.md). Two reads of the Money statement; nothing is written. */
export class ProfitAndLossService {
  constructor(
    private readonly money: Pick<MoneyService, 'period' | 'orderLevel'> = moneyService,
    private readonly operating: Pick<OperatingCostService, 'groups' | 'groupItems'> = operatingCostService,
    private readonly expenses: Pick<ExpenseReadService, 'cashOnly'> = expenseReadService,
    private readonly repository: Pick<BusinessPerformanceRepository, 'storeSettings' | 'firstOrderAt' | 'orderNames'> = new BusinessPerformanceRepository(),
    private readonly flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService,
    private readonly lineRule: typeof lineRuleOf = lineRuleOf,
    private readonly now: () => Date = () => new Date(),
    private readonly returns: Pick<ReturnsService, 'oldestOpenReturns'> = returnsService,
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
      ...(key === 'returnLosses' ? await this.returns.oldestOpenReturns(storeId, range, 100) : {}),
    };
  }

  async read(storeId: string, query: z.infer<typeof profitAndLossQuerySchema>) {
    const { store, today, currentMonth, firstMonth, month } = await this.scope(storeId, query);

    const { range, complete, previousMonth, previousRange } = monthRanges(month, today);
    const [current, previous, rule, expensesOn, freshness] = await Promise.all([
      this.month(storeId, month, range, today, store),
      previousMonth >= firstMonth ? this.month(storeId, previousMonth, previousRange, today, store) : null,
      this.lineRule(storeId),
      this.flags.isEnabledOrThrow(storeId, EXPENSES_FLAG),
      this.flags.isEnabledOrThrow(storeId, 'ad-spend-freshness'),
    ]);
    return {
      month,
      currency: store.currencyCode,
      timezone: store.ianaTimezone,
      firstMonth,
      currentMonth,
      range,
      complete,
      previousRange,
      revenue: {
        basis: 'ORDER_PLACED' as const,
        assumed: true,
        note: current.courierConnected
          ? 'Sales are counted when the order is placed. Courier outcomes do not feed this page yet, so they are assumed.'
          : 'Sales are assumed when the order is placed. No courier is connected to confirm delivery.',
      },
      orders: { counted: current.counts.counted, cancelled: current.counts.cancelled, otherCurrency: current.counts.otherCurrency },
      versions: {
        contract: PROFIT_AND_LOSS_CONTRACT_VERSION,
        orderDiscountNet: rule.discountNet,
        salesWithoutTax: rule.withoutTax,
        adSpendFreshness: freshness,
        expenses: expensesOn,
      },
      lines: compareProfitAndLoss(current.lines, previous?.lines ?? null),
      dataQuality: current.quality,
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
    const read: Array<Awaited<ReturnType<ProfitAndLossService['month']>>> = [];
    // Two at a time: a year must not take every database connection.
    for (let i = 0; i < list.length; i += 2) read.push(...(await Promise.all(list.slice(i, i + 2).map((month) => this.month(storeId, month, monthRanges(month, today).range, today, store)))));
    return {
      currency: store.currencyCode,
      timezone: store.ianaTimezone,
      firstMonth,
      currentMonth,
      months: list.map((month, i) => {
        const { range, complete } = monthRanges(month, today);
        return { month, range, complete, orders: read[i]!.counts.counted };
      }),
      revenue: { basis: 'ORDER_PLACED' as const, assumed: true },
      lines: profitAndLossMonths(read.map((m) => m.lines)),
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
    const level = await this.money.orderLevel(storeId, range.from, range.to, store.currencyCode);
    const every = level.truncated ? [] : level.rows.map(profitAndLossOrder);
    return {
      month, currency: store.currencyCode, timezone: store.ianaTimezone, firstMonth, currentMonth, range, complete,
      /** More orders than one read allows: no list, rather than a part that looks like all of it. */
      truncated: level.truncated,
      counts: {
        ...level.counts,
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
    });
    return { lines, counts: period.counts, quality: period.quality, courierConnected: period.shipping.courierConnected };
  }
}

export const profitAndLossService = new ProfitAndLossService();
