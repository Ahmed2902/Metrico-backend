/**
 * What the payments of expenses mean for profit and for cash (AHM-324, docs/EXPENSES.md). Pure: no database, no clock, no FX.
 * The two are separate on purpose: profit takes a payment spread over the days it covers (`profitCharge`), cash takes it whole
 * on one day (`cashPlace`). No read uses both for one figure.
 */
import { expenseCost } from './fee-vat.js';
import { dailyShares, type ExpensePlan, type PaymentStatus, type PlannedPayment } from './expense-schedule.js';
import type { Charge } from './operating-costs.js';

export type ExpenseKind = 'EXPENSE' | 'CASH_ONLY';
export interface NamedGroup {
  id: string;
  name: string;
  category: string;
}
export interface ExpenseRecord extends ExpensePlan {
  id: string;
  name: string;
  kind: ExpenseKind;
  /** The VAT on the bill, as the merchant said it (docs/VAT.md). */
  vatPercent?: number | null;
  vatOnTop?: boolean;
}

/** One amount as entered, and in the store currency or null with the reason. */
export interface Money {
  amount: number;
  currency: string;
  storeAmount: number | null;
  reason: string | null;
}
/** A payment with its amounts converted, once, for profit and cash alike. */
export interface ValuedPayment {
  expense: ExpenseRecord;
  payment: PlannedPayment;
  status: PaymentStatus;
  paidAssumed: boolean;
  planned: Money;
  /** Set only when it was marked paid by hand. */
  paid: (Money & { date: string }) | null;
  /** What leaves the bank: what counts for this payment, with VAT that comes on top of it. */
  toPay: Money;
  /** The rate used, when the amount was converted. */
  fx?: { from: string; rate: string; rateDate: string; quality: string };
}
/** What counts for a payment as it was entered: what was really paid, otherwise what is planned. Profit starts from it, cash from `toPay`. */
export const effective = (p: ValuedPayment): Money => p.paid ?? p.planned;

/** The day whose exchange rate a payment uses: the day it was paid, otherwise its own day. There are no rates for days ahead. */
export const rateDay = (payment: PlannedPayment, today: string): string => {
  const day = payment.stored?.paidDate ?? payment.date;
  return day > today ? today : day;
};

export function answerPayment(p: ValuedPayment) {
  const { expense, payment } = p;
  return {
    expenseId: expense.id,
    name: expense.name,
    kind: expense.kind,
    periodStart: payment.periodStart,
    date: payment.date,
    covers: expense.kind === 'CASH_ONLY' ? null : payment.covers,
    planned: p.planned,
    paid: p.paid,
    toPay: p.toPay,
    paidAssumed: p.paidAssumed,
    changed: payment.stored?.plannedAmount != null,
    status: p.status,
  };
}
export type PaymentAnswer = ReturnType<typeof answerPayment>;

/** A payment as a cost of the days it covers, with only the VAT the business does not get back. Null for what is no cost: money that is cash only, and a skipped payment. */
export function profitCharge(p: ValuedPayment, { unit, getsVatBack }: { unit: number; getsVatBack: boolean | null }, names: { group: NamedGroup | null; department: { id: string; name: string } | null }): Charge | null {
  const { expense, payment } = p;
  if (expense.kind === 'CASH_ONLY' || p.status === 'SKIPPED') return null;
  const { storeAmount: entered, reason } = effective(p);
  const storeAmount = entered === null ? null : expenseCost(entered, expense, getsVatBack, unit);
  return {
    kind: expense.repeat === 'ONCE' ? 'ONE_OFF' : 'FIXED',
    id: expense.id,
    name: expense.name,
    category: names.group?.category ?? 'OTHER',
    when: payment.date,
    amount: storeAmount,
    ...(storeAmount === null ? { unavailableReason: reason ?? 'UNAVAILABLE' } : { days: dailyShares(expense, payment, Math.round(storeAmount * unit)) }),
    ...(p.fx ? { fx: p.fx } : {}),
    covers: payment.covers,
    group: names.group,
    department: names.department,
  };
}

/**
 * The one place of a payment in the cash forecast. IN_BALANCE: left on or before the day of the balance. SINCE_BALANCE: left
 * after it, up to today, so it lowers the opening balance. WEEKS: still to pay. NOWHERE: skipped.
 */
export function cashPlace(p: Pick<ValuedPayment, 'status' | 'paid' | 'payment'>, balanceDate: string | null): 'IN_BALANCE' | 'SINCE_BALANCE' | 'WEEKS' | 'NOWHERE' {
  if (p.status === 'SKIPPED') return 'NOWHERE';
  if (p.status !== 'PAID') return 'WEEKS';
  const left = p.paid?.date ?? p.payment.date;
  return balanceDate === null || left <= balanceDate ? 'IN_BALANCE' : 'SINCE_BALANCE';
}

export interface CashExpensePayment {
  expenseId: string;
  name: string;
  kind: ExpenseKind;
  once: boolean;
  dueDate: string;
  amount: number | null;
  status: PaymentStatus;
}
/** The payments of expenses as the cash forecast needs them. */
export function cashView(payments: readonly ValuedPayment[], input: { balanceDate: string | null; end: string }) {
  const due: CashExpensePayment[] = [];
  const since = { amount: 0 as number | null, payments: 0 };
  let paidOnBalanceDay = 0;
  let takenAsPaid = false;
  for (const p of payments) {
    const { amount, id, name, kind, repeat } = { ...p.expense, amount: p.toPay.storeAmount };
    const place = cashPlace(p, input.balanceDate);
    if (place === 'WEEKS' && p.payment.date <= input.end) {
      due.push({ expenseId: id, name, kind, once: repeat === 'ONCE', dueDate: p.payment.date, amount, status: p.status });
      if (p.expense.trackPaymentsFrom === null) takenAsPaid = true;
    }
    if (place === 'SINCE_BALANCE') {
      since.payments += 1;
      since.amount = since.amount === null || amount === null ? null : since.amount + amount;
      if (p.paidAssumed) takenAsPaid = true;
    }
    if (place === 'IN_BALANCE' && (p.paid?.date ?? p.payment.date) === input.balanceDate) {
      paidOnBalanceDay += 1;
      if (p.paidAssumed) takenAsPaid = true;
    }
  }
  return { due: due.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name)), since, paidOnBalanceDay, takenAsPaid };
}
export type CashExpenses = ReturnType<typeof cashView>;

export interface Part {
  total: number | null;
  knownTotal: number;
  paid: number | null;
  stillToPay: number | null;
  notConverted: number;
}
/** Payments added up as they leave the bank: all, paid (or taken as paid), and still to pay. A skipped one is not a payment. */
export function partOf(payments: readonly ValuedPayment[], unit: number): Part {
  const sums = { paid: { minor: 0, unknown: 0 }, open: { minor: 0, unknown: 0 } };
  for (const p of payments) {
    if (p.status === 'SKIPPED') continue;
    const sum = p.status === 'PAID' ? sums.paid : sums.open;
    const { storeAmount } = p.toPay;
    if (storeAmount === null) sum.unknown += 1;
    else sum.minor += Math.round(storeAmount * unit);
  }
  const { paid, open } = sums;
  const known = (paid.minor + open.minor) / unit;
  return { total: paid.unknown + open.unknown > 0 ? null : known, knownTotal: known, paid: paid.unknown > 0 ? null : paid.minor / unit, stillToPay: open.unknown > 0 ? null : open.minor / unit, notConverted: paid.unknown + open.unknown };
}

/** One part per group or department, the largest first. `key` null: without one. */
export function partsBy(payments: readonly ValuedPayment[], unit: number, key: (p: ValuedPayment) => { id: string; name: string } | null): Array<Part & { id: string | null; name: string | null }> {
  const lists = new Map<string, { named: { id: string; name: string } | null; payments: ValuedPayment[] }>();
  for (const p of payments) {
    if (p.status === 'SKIPPED') continue;
    const named = key(p);
    const list = lists.get(named?.id ?? '') ?? { named, payments: [] };
    list.payments.push(p);
    lists.set(named?.id ?? '', list);
  }
  return [...lists.values()].map((l) => ({ id: l.named?.id ?? null, name: l.named?.name ?? null, ...partOf(l.payments, unit) })).sort((a, b) => b.knownTotal - a.knownTotal || (a.name ?? '').localeCompare(b.name ?? ''));
}

/** Adds amounts per calendar month. A month with an unknown part is null. */
export function monthTotals(charges: readonly Charge[], before: string, unit: number): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const charge of charges) {
    if (charge.amount === null) {
      for (let day = charge.covers!.from; day <= charge.covers!.to && day < before; day = nextMonth(day)) out.set(day.slice(0, 7), null);
      continue;
    }
    for (const { date, minor } of charge.days ?? []) {
      if (date >= before) continue;
      const known = out.has(date.slice(0, 7)) ? out.get(date.slice(0, 7))! : 0;
      out.set(date.slice(0, 7), known === null ? null : known + minor);
    }
  }
  for (const [month, minor] of out) if (minor !== null) out.set(month, minor / unit);
  return out;
}
const nextMonth = (date: string) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
};
