import { addDateDays, storeDate } from '../../lib/store-dates.js';
import { AppError } from '../../errors/app-error.js';
import { featureFlagService } from '../feature-flags/index.js';
import { convertCostsBetween, inStoreCurrency, type CostConverter } from './cost-currency.js';
import { paymentStatus, paymentsUntil, type ExpensePlan, type PlannedPayment } from './expense-schedule.js';
import { billTotal } from './fee-vat.js';
import { cashView, profitCharge, rateDay, type CashExpenses, type ExpenseRecord, type Money, type NamedGroup, type ValuedPayment } from './expense-views.js';
import { ExpenseRepository, type DepartmentRow, type ExpenseRow, type GroupRow } from './expense.repository.js';
import { minorDigits, type Charge } from './operating-costs.js';

export const EXPENSES_FLAG = 'expenses';

export interface CostContext {
  currency: string;
  timeZone: string;
  today: string;
  /** Minor units in one unit of the store currency. */
  unit: number;
  /** Whether the business gets back the VAT it pays: then that VAT is no cost in profit. Null: the merchant has not said. */
  getsVatBack: boolean | null;
}
/** One bill and the VAT rate the merchant says it has. The costs from before expenses have nowhere to say it. */
export interface Bill {
  source: 'EXPENSE' | 'OLD_MONTHLY_COST' | 'OLD_ONE_OFF_COST';
  id: string;
  name: string;
  group: string | null;
  /** Wages carry no VAT. Only a hint: the merchant still says so. */
  usuallyNoVat: boolean;
  /** `YYYY-MM-DD`, or the month of an old monthly cost. */
  date: string;
  /** In the store currency, null without an exchange rate. */
  amount: number | null;
  /** 0: no VAT on it. Null: not said. */
  vatPercent: number | null;
  /** The amount was entered without the VAT. */
  vatOnTop: boolean;
}
/** An expense with its payments of a period. */
export interface DueExpense {
  expense: ExpenseRow;
  group: GroupRow | null;
  payments: ValuedPayment[];
}
/** The first payment comes up to a month after the start and can cover the month before it. A payment covers at most a year. */
const startedBy = (date: string) => addDateDays(date, 62);
const notEndedBefore = (date: string) => addDateDays(date, -366);

/**
 * Expenses for the readers of money and cash (AHM-324). Behind the store flag `expenses`: off means nothing here counts. A flag
 * that cannot be read is an error, because "off" would quietly show a higher profit.
 */
export class ExpenseReadService {
  constructor(
    private readonly repository: Pick<ExpenseRepository, 'storeInfo' | 'between' | 'forCash' | 'tracked' | 'movedCosts' | 'groups' | 'departments' | 'activeCostItems'> = new ExpenseRepository(),
    private readonly flags: Pick<typeof featureFlagService, 'isEnabledOrThrow'> = featureFlagService,
    /** Makes a converter for amounts on days of one range. */
    private readonly converter: (firstDate: string, lastDate: string) => CostConverter = convertCostsBetween,
    private readonly now: () => Date = () => new Date(),
  ) {}

  enabled(storeId: string): Promise<boolean> {
    return this.flags.isEnabledOrThrow(storeId, EXPENSES_FLAG);
  }

  async context(storeId: string): Promise<CostContext> {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return { currency: store.currencyCode, timeZone: store.ianaTimezone, today: storeDate(this.now(), store.ianaTimezone), unit: 10 ** minorDigits(store.currencyCode), getsVatBack: store.getsVatBack ?? null };
  }

  /** The payments with their status and their amounts in the store currency. One rate per payment, for profit and cash alike. */
  async value(payments: ReadonlyArray<{ expense: ExpenseRecord; payment: PlannedPayment }>, context: Pick<CostContext, 'currency' | 'today' | 'unit'>): Promise<ValuedPayment[]> {
    const days = payments.map(({ payment }) => rateDay(payment, context.today)).sort();
    const convert = this.converter(days[0] ?? context.today, days.at(-1) ?? context.today);
    const rates = new Map<string, ReturnType<typeof inStoreCurrency>>();
    const money = async (amount: number, currency: string, day: string) => {
      const key = `${amount}:${currency}:${day}`;
      const converted = await (rates.get(key) ?? rates.set(key, inStoreCurrency(convert, amount, currency, context.currency, day, context.today)).get(key)!);
      const storeAmount = converted.amount === null ? null : Math.round(converted.amount * context.unit) / context.unit;
      return { money: { amount, currency, storeAmount, reason: converted.unavailableReason ?? null } satisfies Money, fx: converted.fx };
    };
    const out: ValuedPayment[] = [];
    for (const { expense, payment } of payments) {
      const day = rateDay(payment, context.today);
      const { currencyCode } = payment.version;
      const planned = await money(payment.planned, currencyCode, day);
      const { stored } = payment;
      const paid = stored?.paidDate && stored.paidAmount !== null ? { ...(await money(stored.paidAmount, currencyCode, day)), date: stored.paidDate } : null;
      const fx = (paid ?? planned).fx;
      const counts = (paid ?? planned).money;
      const toPay: Money = { ...counts, amount: billTotal(counts.amount, expense, 10 ** minorDigits(currencyCode)), storeAmount: counts.storeAmount === null ? null : billTotal(counts.storeAmount, expense, context.unit) };
      out.push({ expense, payment, ...paymentStatus(expense, payment, context.today), planned: planned.money, paid: paid && { ...paid.money, date: paid.date }, toPay, ...(fx ? { fx } : {}) });
    }
    return out;
  }

  async names(storeId: string): Promise<{ groups: Map<string, GroupRow>; departments: Map<string, DepartmentRow> }> {
    const [groups, departments] = await Promise.all([this.repository.groups(storeId), this.repository.departments(storeId)]);
    return { groups: new Map(groups.map((g) => [g.id, g])), departments: new Map(departments.map((d) => [d.id, d])) };
  }

  /** The payments of these expenses as costs of the days they cover, for payments with a covered day in the range. */
  async profitCharges(expenses: readonly ExpenseRecord[], range: { from: string; to: string }, context: Pick<CostContext, 'currency' | 'today' | 'unit' | 'getsVatBack'>, names: { groups: ReadonlyMap<string, NamedGroup>; departments: ReadonlyMap<string, { id: string; name: string }> }): Promise<Charge[]> {
    const payments = expenses
      .filter((expense) => expense.kind === 'EXPENSE')
      .flatMap((expense) => coveredPayments(expense, range.from, range.to).map((payment) => ({ expense, payment })));
    return (await this.value(payments, context)).flatMap((p) => {
      const { groupId, departmentId } = p.payment.version;
      const charge = profitCharge(p, context, { group: (groupId && names.groups.get(groupId)) || null, department: (departmentId && names.departments.get(departmentId)) || null });
      return charge ? [charge] : [];
    });
  }

  /** What expenses add to the costs of a range. Null while the flag is off. */
  async charges(storeId: string, range: { from: string; to: string }, context: Pick<CostContext, 'currency' | 'today' | 'unit'>): Promise<{ charges: Charge[]; moved: Map<string, string> } | null> {
    if (!(await this.enabled(storeId))) return null;
    const [expenses, names, moved, store] = await Promise.all([this.repository.between(storeId, startedBy(range.to), notEndedBefore(range.from)), this.names(storeId), this.repository.movedCosts(storeId), this.repository.storeInfo(storeId)]);
    return { charges: await this.profitCharges(expenses, range, { ...context, getsVatBack: store?.getsVatBack ?? null }, names), moved };
  }

  /** The bills of a range by the day they are due, for the VAT inside them (docs/VAT.md). A skipped one is no bill. Null while the flag is off. */
  async bills(storeId: string, range: { from: string; to: string }, context: Pick<CostContext, 'currency' | 'today' | 'unit'>): Promise<{ bills: Bill[]; moved: Map<string, string> } | null> {
    if (!(await this.enabled(storeId))) return null;
    const [expenses, names, moved] = await Promise.all([this.repository.between(storeId, startedBy(range.to), notEndedBefore(range.from)), this.names(storeId), this.repository.movedCosts(storeId)]);
    const byId = new Map(expenses.map((expense) => [expense.id, expense]));
    const payments = expenses
      .filter((expense) => expense.kind === 'EXPENSE')
      .flatMap((expense) => paymentsUntil(expense, range.to, range.from).filter((p) => p.date >= range.from && p.date <= range.to && !p.stored?.skipped).map((payment) => ({ expense, payment })));
    const bills = (await this.value(payments, context)).map((p): Bill => {
      const { groupId } = p.payment.version;
      const group = groupId === null ? undefined : names.groups.get(groupId);
      return { source: 'EXPENSE', id: p.expense.id, name: p.expense.name, group: group?.name ?? null, usuallyNoVat: group?.starterKey === 'SALARIES', date: p.payment.date, amount: (p.paid ?? p.planned).storeAmount, vatPercent: byId.get(p.expense.id)!.vatPercent, vatOnTop: byId.get(p.expense.id)!.vatOnTop };
    });
    return { bills, moved };
  }

  /**
   * Every expense with a payment due in a period, cash only ones included, and with `late` also those with an older payment that is still
   * not paid (docs/COSTS_AND_EXPENSES.md). A salary is up to four of them. Null while the flag is off.
   */
  async due(storeId: string, range: { from: string; to: string }, late: boolean, context: Pick<CostContext, 'currency' | 'today' | 'unit'>): Promise<{ expenses: DueExpense[]; moved: Map<string, string> } | null> {
    if (!(await this.enabled(storeId))) return null;
    const [rows, tracked, names, moved] = await Promise.all([this.repository.between(storeId, startedBy(range.to), notEndedBefore(range.from)), late ? this.repository.tracked(storeId) : [], this.names(storeId), this.repository.movedCosts(storeId)]);
    const all = [...new Map([...rows, ...tracked].map((row) => [row.id, row])).values()];
    const found = all.flatMap((expense) => {
      const from = late && expense.trackPaymentsFrom !== null && expense.trackPaymentsFrom < range.from ? expense.trackPaymentsFrom : range.from;
      return paymentsUntil(expense, range.to, from)
        .filter((p) => p.date <= range.to && (p.date >= range.from || (late && paymentStatus(expense, p, context.today).status === 'LATE')))
        .map((payment) => ({ expense, payment }));
    });
    const payments = new Map<string, ValuedPayment[]>();
    for (const p of await this.value(found, context)) payments.set(p.expense.id, [...(payments.get(p.expense.id) ?? []), p]);
    // Also one without a payment in the period: what it costs is spread over the days it covers.
    const covers = (expense: ExpensePlan) => coveredPayments(expense, range.from, range.to).length > 0;
    return {
      moved,
      expenses: all
        .filter((expense) => payments.has(expense.id) || covers(expense))
        .map((expense) => {
          const groupId = (payments.get(expense.id)?.at(-1)?.payment.version ?? expense.versions.at(-1))?.groupId ?? null;
          return { expense, group: (groupId && names.groups.get(groupId)) || null, payments: payments.get(expense.id) ?? [] };
        }),
    };
  }

  /**
   * Money paid out in a period that is not a cost, such as a loan repayment (AHM-325). Only what was paid, on the day it was
   * paid: a payment still to make, or late, is not money that left. Null while the flag is off. `amount` is null when a payment
   * cannot be converted; `knownAmount` is what could be.
   */
  async cashOnly(storeId: string, range: { from: string; to: string }, context: Pick<CostContext, 'currency' | 'today' | 'unit'>): Promise<{ amount: number | null; knownAmount: number } | null> {
    if (!(await this.enabled(storeId))) return null;
    const expenses = await this.repository.forCash(storeId, range.from);
    // Also the payments of earlier and later periods that were paid inside this one.
    const payments = expenses
      .filter((expense) => expense.kind === 'CASH_ONLY')
      .flatMap((expense) => paymentsUntil(expense, cashHorizon(expense, range.to), cashStart(expense, range.from)).map((payment) => ({ expense, payment })));
    let minor = 0;
    let unknown = false;
    for (const paid of await this.value(payments, context)) {
      const on = paid.paid?.date ?? paid.payment.date;
      if (paid.status !== 'PAID' || on < range.from || on > range.to) continue;
      const amount = paid.toPay.storeAmount;
      if (amount === null) unknown = true;
      else minor += Math.round(amount * context.unit);
    }
    return { amount: unknown ? null : minor / context.unit, knownAmount: minor / context.unit };
  }

  /** The payments of expenses for the cash forecast, each in one place. Null while the flag is off. */
  async cash(storeId: string, range: { today: string; end: string; balanceDate: string | null }, context: Pick<CostContext, 'currency' | 'today' | 'unit'>): Promise<{ view: CashExpenses; moved: Map<string, string> } | null> {
    if (!(await this.enabled(storeId))) return null;
    const [expenses, moved] = await Promise.all([this.repository.forCash(storeId, range.balanceDate ?? range.today), this.repository.movedCosts(storeId)]);
    const payments = expenses.flatMap((expense) =>
      paymentsUntil(expense, cashHorizon(expense, range.end), cashStart(expense, range.balanceDate ?? range.today))
        .filter((payment) => {
          const { status, paidAssumed } = paymentStatus(expense, payment, range.today);
          const paidOn = payment.stored?.paidDate ?? (paidAssumed ? payment.date : null);
          // What left before the day of the balance is in it already: no rate is looked up for it.
          return status !== 'SKIPPED' && (paidOn === null || (range.balanceDate !== null && paidOn >= range.balanceDate));
        })
        .map((payment) => ({ expense, payment })),
    );
    return { view: cashView(await this.value(payments, context), { balanceDate: range.balanceDate, end: range.end }), moved };
  }

  /** Payments marked by hand that are past their day. Null while the flag is off. */
  async late(storeId: string, now: Date): Promise<{ currency: string; today: string; payments: Array<{ date: string; amount: number | null }> } | null> {
    if (!(await this.enabled(storeId))) return null;
    const store = await this.context(storeId);
    const context = { ...store, today: storeDate(now, store.timeZone) };
    const found = (await this.repository.tracked(storeId)).flatMap((expense) => paymentsUntil(expense, context.today, expense.trackPaymentsFrom ?? '').filter((payment) => paymentStatus(expense, payment, context.today).status === 'LATE').map((payment) => ({ expense, payment })));
    return { currency: context.currency, today: context.today, payments: (await this.value(found, context)).map((p) => ({ date: p.payment.date, amount: p.toPay.storeAmount })) };
  }

  /** The names of the costs per piece or per order that are on, for the warning about packaging that counts twice. */
  itemNames(storeId: string): Promise<string[]> {
    return this.repository.activeCostItems(storeId);
  }

  async isMoved(storeId: string, costKey: string): Promise<boolean> {
    return (await this.enabled(storeId)) && (await this.repository.movedCosts(storeId)).has(costKey);
  }
}

/** The last week, or later when a payment further ahead was already paid: that money has left. */
function cashHorizon(expense: ExpensePlan, end: string): string {
  const paid = expense.payments.filter((p) => p.paidDate !== null).map((p) => addDateDays(p.periodStart, 31));
  return [end, ...paid].sort().at(-1)!;
}

/** The first day that can hold a payment the forecast needs: one still to make, or one that left since the balance. */
function cashStart(expense: ExpensePlan, since: string): string {
  const paid = expense.payments.filter((p) => p.paidDate !== null && p.paidDate >= since).map((p) => p.periodStart);
  return [since, ...(expense.trackPaymentsFrom === null ? [] : [expense.trackPaymentsFrom]), ...paid].sort()[0]!;
}

/** The payments of an expense that cover a day of a range. */
export const coveredPayments = (expense: ExpensePlan, from: string, to: string): PlannedPayment[] => paymentsUntil(expense, to, from).filter((p) => p.covers.from <= to && p.covers.to >= from);
/** Whether an old monthly cost still counts in a month. */
export const stillCounts = (moved: ReadonlyMap<string, string>, costKey: string, month: string) => !(moved.has(costKey) && month >= moved.get(costKey)!);

export const expenseReadService = new ExpenseReadService();
