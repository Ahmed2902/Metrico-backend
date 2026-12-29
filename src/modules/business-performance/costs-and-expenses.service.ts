import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { adVatCostRates, adVatRates, expenseReadService, minorDigits, operatingCostService, type ExpenseReadService, type OperatingCostService } from '../costs/index.js';
import { convertPurchaseAmount, stockPurchaseService, type PurchaseConverter, type StockPurchaseService } from '../inventory/index.js';
import { BusinessPerformanceRepository } from './business-performance.repository.js';
import { automaticRows, COST_KINDS, expenseRows, oldCostRows, packagingWarnings, sortRows, stockLossRows, stockRow, totalsOf } from './costs-and-expenses.js';
import { moneyService, type MoneyService } from './money.service.js';
import { monthRanges } from './profit-and-loss.js';
import { vatService, type VatService } from './vat.service.js';

export const costsAndExpensesQuerySchema = z.object({
  month: z.string().regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-03').optional(),
  /** One or more, with a comma between them. */
  kind: z.string().optional().transform((v, context) => {
    const kinds = (v ?? '').split(',').filter(Boolean);
    if (kinds.every((k): k is (typeof COST_KINDS)[number] => (COST_KINDS as readonly string[]).includes(k))) return kinds;
    context.addIssue({ code: 'custom', message: `Use one or more of ${COST_KINDS.join(', ')}` });
    return z.NEVER;
  }),
  repeats: z.enum(['repeating', 'once']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Everything a store pays for in a month (docs/COSTS_AND_EXPENSES.md). It adds up what other services work out; it has no money rule of its own. */
export class CostsAndExpensesService {
  constructor(
    private readonly store: Pick<BusinessPerformanceRepository, 'storeSettings' | 'firstOrderAt'> = new BusinessPerformanceRepository(),
    private readonly money: Pick<MoneyService, 'period'> = moneyService,
    private readonly expenses: Pick<ExpenseReadService, 'due' | 'itemNames'> = expenseReadService,
    private readonly operating: Pick<OperatingCostService, 'items'> = operatingCostService,
    private readonly purchases: Pick<StockPurchaseService, 'touching'> = stockPurchaseService,
    private readonly vat: Pick<VatService, 'feeVat'> = vatService,
    private readonly convert: PurchaseConverter = convertPurchaseAmount,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(storeId: string, query: z.infer<typeof costsAndExpensesQuerySchema>) {
    const store = await this.store.storeSettings(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const { currencyCode: currency } = store;
    const today = storeDate(this.now(), store.ianaTimezone);
    const currentMonth = today.slice(0, 7);
    const month = query.month ?? currentMonth;
    // A month ahead is allowed: it has the payments that are coming.
    const lastMonth = addDateDays(`${currentMonth}-01`, 366).slice(0, 7);
    if (month > lastMonth) throw new AppError(`Pick a month up to ${lastMonth}`, 400, 'COSTS_BAD_MONTH');
    const first = await this.store.firstOrderAt(storeId);
    const unit = 10 ** minorDigits(currency);
    const ahead = month > currentMonth;
    /** Payments of the whole month, costs up to today: the days the profit and loss of the month has. */
    const days = { from: `${month}-01`, to: addDateDays(addDateDays(`${month}-01`, 32).slice(0, 8) + '01', -1) };
    const { range, complete } = ahead ? { range: null, complete: false } : monthRanges(month, today);
    const late = month === currentMonth;
    const context = { currency, today, unit };

    const [due, items, purchases, period, fees, itemNames] = await Promise.all([
      this.expenses.due(storeId, days, late, context),
      range ? this.operating.items(storeId, range) : [],
      this.purchases.touching(storeId, days.from, days.to, late),
      range ? this.money.period(storeId, range.from, range.to, store) : null,
      range ? this.vat.feeVat(storeId, range, store, today) : [],
      this.expenses.itemNames(storeId),
    ]);
    const all = sortRows([
      ...expenseRows(due?.expenses ?? [], new Map(items.filter((item) => !item.old).map((item) => [item.id, item])), unit),
      ...oldCostRows(items),
      ...stockLossRows(items),
      ...(await Promise.all(purchases.map((p) => stockRow(p, { ...days, late }, today, unit, (amount, date) => this.convert(amount, p.currencyCode, currency, date))))),
      ...(period ? automaticRows(period.total, { said: adVatRates(store), cost: adVatCostRates(store) }, fees, unit) : []),
    ]);
    const shown = all.filter((r) => (query.kind.length === 0 || query.kind.includes(r.kind)) && (!query.repeats || (r.repeat !== null && (r.repeat !== 'ONCE') === (query.repeats === 'repeating'))));
    const from = (query.page - 1) * query.limit;
    return {
      month, currency, timezone: store.ianaTimezone, today, currentMonth, lastMonth,
      firstMonth: first ? storeDate(first, store.ianaTimezone).slice(0, 7) : currentMonth,
      /** The days `inProfit` covers. Null for a month ahead: nothing is a cost yet. */
      range, complete,
      getsVatBack: store.getsVatBack ?? null,
      /** Of the whole month, whatever the filters are. `inProfit` is the costs of the profit and loss. */
      totals: totalsOf(all),
      /** What is probably entered in a wrong place, of the whole month. */
      warnings: packagingWarnings(all, itemNames),
      items: shown.slice(from, from + query.limit),
      pagination: { page: query.page, limit: query.limit, total: shown.length, pages: Math.ceil(shown.length / query.limit) },
    };
  }
}
export const costsAndExpensesService = new CostsAndExpensesService();
