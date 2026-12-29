import { AppError } from '../../errors/app-error.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { convertCost, inStoreCurrency, type CostConverter } from './cost-currency.js';
import { expenseReadService, stillCounts, type Bill, type ExpenseReadService } from './expense-read.service.js';
import { OperatingCostRepository, type FixedCostRow, type OneOffRow } from './operating-cost.repository.js';
import type { FixedCostChangeInput, FixedCostCreateInput, OneOffCreateInput } from './operating-cost.schema.js';
import { stockLossService, type StockLossService } from './stock-loss.service.js';
import { addMonths, chargeGroups, daysInMonth, fixedActiveInMonth, minorDigits, monthOf, monthsBetween, spreadCharges, type Charge } from './operating-costs.js';

/** The part of the money that expenses add to a month: up to today, and in the whole month. Null: an amount could not be converted. */
export interface ExpenseMonth {
  fixed: { soFar: number | null; month: number | null };
  oneOff: { soFar: number | null; month: number | null };
}

/** The days of a period a charge covers, whether or not its amount is known. */
function coveredDays(charge: Charge, from: string, to: string): string[] {
  const covers = charge.covers ?? (charge.kind === 'FIXED' ? { from: `${charge.when}-01`, to: `${charge.when}-${daysInMonth(charge.when)}` } : { from: charge.when, to: charge.when });
  const days: string[] = [];
  for (let day = covers.from < from ? from : covers.from; day <= covers.to && day <= to; day = addDateDays(day, 1)) days.push(day);
  return days;
}

export class OperatingCostService {
  constructor(
    private readonly repository: OperatingCostRepository = new OperatingCostRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly convert: CostConverter = convertCost,
    private readonly expenses: Pick<ExpenseReadService, 'enabled' | 'charges' | 'cash' | 'isMoved' | 'bills'> = expenseReadService,
    private readonly losses: Pick<StockLossService, 'charges'> = stockLossService,
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  // --- monthly fixed costs ----------------------------------------------------------------------------------------

  listFixed(storeId: string) {
    return this.repository.fixedHeads(storeId);
  }

  async fixedHistory(storeId: string, costKey: string) {
    const history = await this.repository.fixedHistory(storeId, costKey);
    if (history.length === 0) throw new AppError('Fixed cost not found', 404, 'FIXED_COST_NOT_FOUND');
    return history;
  }

  async createFixed(storeId: string, userId: string | null, input: FixedCostCreateInput) {
    const store = await this.store(storeId);
    return this.repository.createFixed(storeId, {
      name: input.name,
      category: input.category,
      amount: input.amount,
      currencyCode: input.currencyCode ?? store.currencyCode,
      startMonth: input.startMonth,
      endMonth: input.endMonth ?? null,
      notes: input.notes ?? null,
      createdByUserId: userId,
    });
  }

  /** A cost that became an expense is changed there. Its old record only counts again when that expense is removed. */
  private async refuseMoved(storeId: string, costKey: string): Promise<boolean> {
    const enabled = await this.expenses.enabled(storeId);
    if (enabled && (await this.expenses.isMoved(storeId, costKey))) throw new AppError('That cost has a payment day now. Change it under expenses', 409, 'FIXED_COST_MOVED');
    return enabled;
  }

  private written(row: FixedCostRow | null): FixedCostRow {
    if (!row) throw new AppError('That cost was changed a moment ago. Look at it and try again', 409, 'FIXED_COST_CHANGED');
    return row;
  }

  /**
   * A change applies from `fromMonth` on. The version before it stops the month before, so earlier months keep the amount
   * they had. A change cannot start at or before the current version's start month.
   */
  async changeFixed(storeId: string, userId: string | null, costKey: string, input: FixedCostChangeInput) {
    const history = await this.fixedHistory(storeId, costKey);
    const notMoved = await this.refuseMoved(storeId, costKey);
    const head: FixedCostRow = history[history.length - 1]!;
    if (input.fromMonth <= head.startMonth) throw new AppError('A change must start after the current version started', 409, 'FIXED_COST_VERSION_ORDER');
    if (head.endMonth !== null && input.fromMonth > head.endMonth) throw new AppError('That cost has already ended: add a new one instead', 409, 'FIXED_COST_ENDED');
    const row = await this.repository.appendFixedVersion(storeId, head, addMonths(input.fromMonth, -1), {
      name: input.name ?? head.name,
      category: head.category,
      amount: input.amount ?? head.amount,
      currencyCode: input.currencyCode ?? head.currencyCode,
      startMonth: input.fromMonth,
      endMonth: head.endMonth,
      notes: input.notes ?? head.notes,
      createdByUserId: userId,
    }, notMoved);
    return this.written(row);
  }

  /** Stops charging after `lastMonth`. Earlier months, and the history, are untouched. */
  async endFixed(storeId: string, costKey: string, lastMonth: string) {
    const history = await this.fixedHistory(storeId, costKey);
    const notMoved = await this.refuseMoved(storeId, costKey);
    const head = history[history.length - 1]!;
    if (lastMonth < head.startMonth) throw new AppError('The last month cannot be before the cost started', 400, 'FIXED_COST_BAD_RANGE');
    if (head.endMonth !== null && lastMonth >= head.endMonth) throw new AppError('That cost has already ended', 409, 'FIXED_COST_ALREADY_ENDED');
    return this.written(await this.repository.endFixed(storeId, head, lastMonth, notMoved));
  }

  // --- one-off expenses -------------------------------------------------------------------------------------------

  async createOneOff(storeId: string, userId: string | null, input: OneOffCreateInput) {
    const store = await this.store(storeId);
    return this.repository.createOneOff(storeId, {
      name: input.name,
      category: input.category,
      amount: input.amount,
      currencyCode: input.currencyCode ?? store.currencyCode,
      expenseDate: input.expenseDate,
      notes: input.notes ?? null,
      createdByUserId: userId,
    });
  }

  async listOneOffs(storeId: string, range: { from?: string; to?: string; days: number }, includeVoided = false) {
    const { from, to } = await this.window(storeId, range);
    return { range: { from, to }, expenses: await this.repository.oneOffs(storeId, from, to, includeVoided) };
  }

  /** Removes an expense from every total. The row stays as history with who and when. */
  async voidOneOff(storeId: string, userId: string | null, id: string) {
    const row = await this.repository.findOneOff(storeId, id);
    if (!row) throw new AppError('Expense not found', 404, 'EXPENSE_NOT_FOUND');
    if (row.voidedAt) throw new AppError('That expense was already removed', 409, 'EXPENSE_ALREADY_VOIDED');
    return this.repository.voidOneOff(id, userId, this.now());
  }

  // --- allocation -------------------------------------------------------------------------------------------------

  private async window(storeId: string, range: { from?: string; to?: string; days: number }) {
    const store = await this.store(storeId);
    const today = storeDate(this.now(), store.ianaTimezone);
    return { store, today, from: range.from ?? addDateDays(today, -(range.days - 1)), to: range.to ?? today };
  }

  /** The costs from before expenses, as charges of a range. `moved`: the ones that became an expense, with the month they did. */
  private async oldCharges(storeId: string, from: string, to: string, currency: string, today: string, moved: ReadonlyMap<string, string>): Promise<Charge[]> {
    const months = monthsBetween(from, to);
    const [fixed, oneOffs] = await Promise.all([
      this.repository.fixedOverlapping(storeId, months[0]!, months[months.length - 1]!),
      this.repository.oneOffs(storeId, from, to),
    ]);
    const charges: Charge[] = [];
    for (const row of fixed) {
      for (const month of months) {
        if (!fixedActiveInMonth(row, month) || !stillCounts(moved, row.costKey, month)) continue;
        charges.push({ kind: 'FIXED', id: row.costKey, name: row.name, category: row.category, when: month, notes: row.notes, ...(await this.fixedInMonth(row, month, currency, today)) });
      }
    }
    for (const row of oneOffs as OneOffRow[]) {
      const converted = await inStoreCurrency(this.convert, row.amount, row.currencyCode, currency, row.expenseDate, today);
      charges.push({ kind: 'ONE_OFF', id: row.id, name: row.name, category: row.category, when: row.expenseDate, notes: row.notes, ...converted });
    }
    return charges;
  }

  /** Everything a period has in its profit that is not of an order: old costs, expenses, and stock that was lost or damaged. One place, so every reader has the same. */
  private async profitCharges(storeId: string, from: string, to: string, currency: string, today: string): Promise<{ charges: Charge[]; usesExpenses: boolean }> {
    const [added, losses] = await Promise.all([this.expenses.charges(storeId, { from, to }, { currency, today, unit: 10 ** minorDigits(currency) }), this.losses.charges(storeId, { from, to })]);
    return { charges: [...(await this.oldCharges(storeId, from, to, currency, today, added?.moved ?? new Map())), ...(added?.charges ?? []), ...losses], usesExpenses: added !== null };
  }

  /** Every bill of a range, old costs included, for the VAT inside them (docs/VAT.md). An old monthly cost counts whole in each of its months. */
  async bills(storeId: string, range: { from: string; to: string }): Promise<Bill[]> {
    const { store, today, from, to } = await this.window(storeId, { ...range, days: 1 });
    const added = await this.expenses.bills(storeId, { from, to }, { currency: store.currencyCode, today, unit: 10 ** minorDigits(store.currencyCode) });
    const old = await this.oldCharges(storeId, from, to, store.currencyCode, today, added?.moved ?? new Map());
    return [
      ...(added?.bills ?? []),
      ...old.map((c): Bill => ({ source: c.kind === 'FIXED' ? 'OLD_MONTHLY_COST' : 'OLD_ONE_OFF_COST', id: c.id, name: c.name, group: null, usuallyNoVat: false, date: c.when, amount: c.amount, vatPercent: null, vatOnTop: false })),
    ];
  }

  /** A monthly cost is converted at the last day of its month. */
  private fixedInMonth(row: Pick<FixedCostRow, 'amount' | 'currencyCode'>, month: string, currency: string, today: string) {
    return inStoreCurrency(this.convert, row.amount, row.currencyCode, currency, `${month}-${String(daysInMonth(month)).padStart(2, '0')}`, today);
  }

  private answer(charges: Charge[], range: { from: string; to: string }, store: { currencyCode: string; ianaTimezone: string }) {
    const { from, to } = range;
    const spread = spreadCharges(charges, from, to, store.currencyCode);
    const converted = charges.filter((c) => c.fx).map((c) => ({ id: c.id, name: c.name, when: c.when, ...c.fx! }));
    return { range: { from, to, timezone: store.ianaTimezone }, currencyCode: store.currencyCode, ...spread, converted };
  }

  /**
   * Fixed and one-off costs spread over the days of a period, in the store currency. A cost in another currency is
   * converted with the existing FX rates; if no rate is available it is listed in `unavailable` and left out of the totals
   * (`complete` is false), never converted silently and never counted as zero.
   *
   * With the store flag `expenses` the payments of expenses are in it too, each over the days it covers, and `expenses` gives the
   * same totals per group and department. Money that is cash only is never in it.
   */
  async operating(storeId: string, range: { from?: string; to?: string; days: number }) {
    const { store, today, from, to } = await this.window(storeId, range);
    const currency = store.currencyCode;
    const { charges, usesExpenses } = await this.profitCharges(storeId, from, to, currency, today);
    return { ...this.answer(charges, { from, to }, store), ...(usesExpenses ? { expenses: chargeGroups(charges, from, to, currency) } : {}) };
  }

  /**
   * The costs of a period per group, old costs under their category, whether or not the store uses expenses (AHM-325). The same
   * charges `operating` spreads, so the groups add up to its totals.
   */
  async groups(storeId: string, range: { from: string; to: string }) {
    const { store, today, from, to } = await this.window(storeId, { from: range.from, to: range.to, days: 1 });
    const currency = store.currencyCode;
    const { charges } = await this.profitCharges(storeId, from, to, currency, today);
    return chargeGroups(charges, from, to, currency).byGroup;
  }

  /** The costs of one group of `groups` in a period, one row per cost, with the days of the period it covers (AHM-325). */
  async groupItems(storeId: string, range: { from: string; to: string }, groupKey: string) {
    return (await this.items(storeId, range, groupKey)).map(({ id, name, amount, knownAmount, days }) => ({ id, name, amount, knownAmount, days }));
  }

  /** Every cost of a period, one row per cost: what each puts into its profit. They add up to `operating` (docs/COSTS_AND_EXPENSES.md). */
  async items(storeId: string, range: { from: string; to: string }, groupKey?: string) {
    const { store, today, from, to } = await this.window(storeId, { from: range.from, to: range.to, days: 1 });
    const currency = store.currencyCode;
    const charges = (await this.profitCharges(storeId, from, to, currency, today)).charges.filter(
      (charge) => groupKey === undefined || (charge.group?.id ?? `OLDER:${charge.category}`) === groupKey,
    );
    const rows = new Map<string, { id: string; name: string; amount: number; notConverted: number; days: Set<string>; charge: Charge }>();
    for (const charge of charges) {
      const spread = spreadCharges([charge], from, to, currency);
      // A charge that could not be converted still covers its days.
      const covered = spread.complete ? spread.days.filter((day) => day.total !== 0).map((day) => day.date) : coveredDays(charge, from, to);
      if (spread.complete && covered.length === 0) continue;
      const row = rows.get(charge.id) ?? { id: charge.id, name: charge.name, amount: 0, notConverted: 0, days: new Set<string>(), charge };
      row.amount = Math.round((row.amount + spread.totals.total) * 1_000_000) / 1_000_000;
      if (!spread.complete) row.notConverted += 1;
      for (const day of covered) row.days.add(day);
      rows.set(charge.id, row);
    }
    return [...rows.values()].map((row) => ({ id: row.id, name: row.name, amount: row.notConverted > 0 ? null : row.amount, knownAmount: row.amount, days: row.days.size, kind: row.charge.kind, category: row.charge.category, when: row.charge.when, notes: row.charge.notes ?? null, old: row.charge.covers === undefined }));
  }

  /**
   * What the cash forecast needs. `spread`: the costs without a payment day, over the days of their month. `payments`: expenses,
   * each payment whole and in one place; null while they are switched off. A cost is in one of the two, never in both.
   */
  async cashCosts(storeId: string, range: { from: string; to: string; balanceDate: string | null }) {
    const { store, today, from, to } = await this.window(storeId, { from: range.from, to: range.to, days: 1 });
    const currency = store.currencyCode;
    const added = await this.expenses.cash(storeId, { today, end: to, balanceDate: range.balanceDate }, { currency, today, unit: 10 ** minorDigits(currency) });
    return { spread: this.answer(await this.oldCharges(storeId, from, to, currency, today, added?.moved ?? new Map()), { from, to }, store), payments: added?.view ?? null };
  }

  /** What expenses cost in the month of today, up to today and as a whole. Null without expenses in it: nothing to add. */
  async expenseMonth(storeId: string, today: string): Promise<ExpenseMonth | null> {
    const store = await this.store(storeId);
    const currency = store.currencyCode;
    const month = monthOf(today);
    const range = { from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` };
    const added = await this.expenses.charges(storeId, range, { currency, today, unit: 10 ** minorDigits(currency) });
    if (!added || added.charges.length === 0) return null;
    const total = (kind: Charge['kind'], to: string) => {
      const charges = added.charges.filter((c) => c.kind === kind && c.covers!.from <= to);
      const spread = spreadCharges(charges, range.from, to, currency);
      return spread.complete ? spread.totals.total : null;
    };
    const part = (kind: Charge['kind']) => ({ soFar: total(kind, today), month: total(kind, range.to) });
    return { fixed: part('FIXED'), oneOff: part('ONE_OFF') };
  }

  /** What an old monthly cost was in each month of a period, in the store currency. Null: it could not be converted. */
  async fixedCostMonths(storeId: string, costKey: string, fromMonth: string, toMonth: string): Promise<Map<string, number | null>> {
    const { store, today } = await this.window(storeId, { days: 1 });
    const out = new Map<string, number | null>();
    const history = await this.repository.fixedHistory(storeId, costKey);
    const unit = 10 ** minorDigits(store.currencyCode);
    for (let month = fromMonth; month <= toMonth; month = addMonths(month, 1)) {
      const row = history.find((r) => fixedActiveInMonth(r, month));
      if (!row) continue;
      const { amount } = await this.fixedInMonth(row, month, store.currencyCode, today);
      out.set(month, amount === null ? null : Math.round(amount * unit) / unit);
    }
    return out;
  }
}

export const operatingCostService = new OperatingCostService();
