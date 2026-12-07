import { AppError } from '../../errors/app-error.js';
import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { fxService } from '../fx/index.js';
import { OperatingCostRepository, type FixedCostRow, type OneOffRow } from './operating-cost.repository.js';
import type { FixedCostChangeInput, FixedCostCreateInput, OneOffCreateInput } from './operating-cost.schema.js';
import { addMonths, daysInMonth, fixedActiveInMonth, monthsBetween, spreadCharges, type Charge } from './operating-costs.js';

type Converter = (amount: number, from: string, to: string, date: string) => Promise<{ amount: number; rate: string; rateDate: string; quality: string } | { unavailable: string }>;

const defaultConverter: Converter = async (amount, from, to, date) => {
  const result = await fxService.convert(String(amount), from, to, date);
  if (result.status === 'UNAVAILABLE') return { unavailable: result.reason };
  const rate = result.rate;
  return {
    amount: Number(result.amount),
    rate: rate.quality === 'UNAVAILABLE' ? '' : rate.rate,
    rateDate: rate.quality === 'UNAVAILABLE' ? '' : rate.rateDate,
    quality: rate.quality,
  };
};

export class OperatingCostService {
  constructor(
    private readonly repository: OperatingCostRepository = new OperatingCostRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly convert: Converter = defaultConverter,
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

  /**
   * A change applies from `fromMonth` on. The version before it stops the month before, so earlier months keep the amount
   * they had. A change cannot start at or before the current version's start month.
   */
  async changeFixed(storeId: string, userId: string | null, costKey: string, input: FixedCostChangeInput) {
    const history = await this.fixedHistory(storeId, costKey);
    const head: FixedCostRow = history[history.length - 1]!;
    if (input.fromMonth <= head.startMonth) throw new AppError('A change must start after the current version started', 409, 'FIXED_COST_VERSION_ORDER');
    if (head.endMonth !== null && input.fromMonth > head.endMonth) throw new AppError('That cost has already ended: add a new one instead', 409, 'FIXED_COST_ENDED');
    return this.repository.appendFixedVersion(storeId, head, addMonths(input.fromMonth, -1), {
      name: input.name ?? head.name,
      category: head.category,
      amount: input.amount ?? head.amount,
      currencyCode: input.currencyCode ?? head.currencyCode,
      startMonth: input.fromMonth,
      endMonth: head.endMonth,
      notes: input.notes ?? head.notes,
      createdByUserId: userId,
    });
  }

  /** Stops charging after `lastMonth`. Earlier months, and the history, are untouched. */
  async endFixed(storeId: string, costKey: string, lastMonth: string) {
    const history = await this.fixedHistory(storeId, costKey);
    const head = history[history.length - 1]!;
    if (lastMonth < head.startMonth) throw new AppError('The last month cannot be before the cost started', 400, 'FIXED_COST_BAD_RANGE');
    if (head.endMonth !== null && lastMonth >= head.endMonth) throw new AppError('That cost has already ended', 409, 'FIXED_COST_ALREADY_ENDED');
    return this.repository.endFixed(head.id, lastMonth);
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

  private async amountInStoreCurrency(
    amount: number,
    currency: string,
    storeCurrency: string,
    date: string,
    today: string,
  ): Promise<Pick<Charge, 'amount' | 'unavailableReason' | 'fx'>> {
    if (currency === storeCurrency) return { amount };
    // Rates exist only for past days: a month or date still ahead is converted at today's rate.
    const result = await this.convert(amount, currency, storeCurrency, date > today ? today : date);
    if ('unavailable' in result) return { amount: null, unavailableReason: `NO_FX_RATE:${currency}->${storeCurrency}` };
    return { amount: result.amount, fx: { from: currency, rate: result.rate, rateDate: result.rateDate, quality: result.quality } };
  }

  /**
   * Fixed and one-off costs spread over the days of a period, in the store currency. A cost in another currency is
   * converted with the existing FX rates; if no rate is available it is listed in `unavailable` and left out of the totals
   * (`complete` is false), never converted silently and never counted as zero.
   */
  async operating(storeId: string, range: { from?: string; to?: string; days: number }) {
    const { store, today, from, to } = await this.window(storeId, range);
    const months = monthsBetween(from, to);
    const [fixed, oneOffs] = await Promise.all([
      this.repository.fixedOverlapping(storeId, months[0]!, months[months.length - 1]!),
      this.repository.oneOffs(storeId, from, to),
    ]);

    const charges: Charge[] = [];
    for (const row of fixed) {
      for (const month of months) {
        if (!fixedActiveInMonth(row, month)) continue;
        const lastDay = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
        const converted = await this.amountInStoreCurrency(row.amount, row.currencyCode, store.currencyCode, lastDay, today);
        charges.push({ kind: 'FIXED', id: row.costKey, name: row.name, category: row.category, when: month, ...converted });
      }
    }
    for (const row of oneOffs as OneOffRow[]) {
      const converted = await this.amountInStoreCurrency(row.amount, row.currencyCode, store.currencyCode, row.expenseDate, today);
      charges.push({ kind: 'ONE_OFF', id: row.id, name: row.name, category: row.category, when: row.expenseDate, ...converted });
    }
    const spread = spreadCharges(charges, from, to, store.currencyCode);
    const converted = charges.filter((c) => c.fx).map((c) => ({ id: c.id, name: c.name, when: c.when, ...c.fx! }));
    return { range: { from, to, timezone: store.ianaTimezone }, currencyCode: store.currencyCode, ...spread, converted };
  }
}

export const operatingCostService = new OperatingCostService();
