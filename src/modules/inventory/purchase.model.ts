/**
 * Stock purchases: totals, the payments built from a supplier's terms, and which changes are allowed. Pure, no database.
 *
 * A payment Metrico built from the terms keeps its own rule (when it is due, and the deposit share). While it is unpaid it is
 * worked out again whenever the purchase's dates or total change. A payment the merchant typed or edited, and any paid
 * payment, never moves. The rule is copied when the purchase is created, so later changes to the supplier's terms do nothing here.
 */
import { addDateDays } from '../../lib/store-dates.js';

export const PURCHASE_STATUSES = ['PLANNED', 'ORDERED', 'RECEIVED', 'CANCELLED'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];
export const BALANCE_DUE = ['ON_ORDER', 'ON_ARRIVAL', 'DAYS_AFTER_ARRIVAL'] as const;
export type BalanceDue = (typeof BALANCE_DUE)[number];
export const PAYMENT_LABELS = ['DEPOSIT', 'BALANCE', 'OTHER'] as const;
export type PaymentLabel = (typeof PAYMENT_LABELS)[number];

export interface SupplierTermsValue {
  supplierName: string;
  depositPercent: number;
  balanceDue: BalanceDue;
  balanceDays: number | null;
}

/** The dates a payment from terms can hang on. */
export interface PurchaseDates {
  orderDate: string;
  expectedArrivalDate: string | null;
  receivedDate: string | null;
}

export interface PaymentValue {
  label: PaymentLabel;
  /** Null while it depends on an arrival date nobody has entered. */
  dueDate: string | null;
  amount: number;
  paidDate: string | null;
  fromTerms: boolean;
  dueRule: BalanceDue | null;
  dueOffsetDays: number | null;
  /** Set on a deposit from terms. Null on a balance from terms, which is whatever is left. */
  depositPercent: number | null;
}
export type StoredPayment = PaymentValue & { id: string };
/** A payment as the merchant sends it: with an id when it is one already on the purchase. */
export interface PaymentInput {
  id?: string | undefined;
  label: PaymentLabel;
  dueDate: string | null;
  amount: number;
}

export const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** "Nile  Textiles " and "nile textiles" are one supplier. Null for no supplier. */
export function supplierKeyOf(name: string | null | undefined): string | null {
  const key = (name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return key === '' ? null : key;
}

export const lineCost = (line: { units: number; unitCost: number | null }) => (line.unitCost === null ? null : roundMoney(line.units * line.unitCost));

/** Null as soon as one line has no cost: a part of the total is not the total. */
export function purchaseTotal(lines: ReadonlyArray<{ units: number; unitCost: number | null }>): number | null {
  let total = 0;
  for (const line of lines) {
    const cost = lineCost(line);
    if (cost === null) return null;
    total += cost;
  }
  return roundMoney(total);
}

function dueDateOf(rule: BalanceDue, offsetDays: number | null, dates: PurchaseDates): string | null {
  if (rule === 'ON_ORDER') return dates.orderDate;
  const arrival = dates.receivedDate ?? dates.expectedArrivalDate;
  if (arrival === null) return null;
  return rule === 'DAYS_AFTER_ARRIVAL' ? addDateDays(arrival, offsetDays ?? 0) : arrival;
}

/** True for a payment that still follows the purchase. */
const follows = (p: PaymentValue) => p.fromTerms && p.paidDate === null && p.dueRule !== null;

/** A balance that came from the terms, also after it was paid or edited: it still knows when a balance is due. */
const isTermsBalance = (p: PaymentValue) => p.dueRule !== null && p.depositPercent === null;

/** The purchase before the change being made. Left out for a new purchase. */
export interface PreviousPlan {
  total?: number | null;
  /** The payments before the merchant's edit: they still have the due rule of a balance the edit removed. */
  payments?: readonly PaymentValue[];
}

/**
 * Works out the unpaid payments from terms again. The balance is the total less everything paid, everything fixed by hand and
 * the unpaid deposit, never below 0. With no known total the amounts stay as they were last known; the dates still follow.
 *
 * When nothing unpaid can take what is left (the balance was paid before the total rose), one more balance is added on the same
 * due rule, or on the order date when there was only a deposit. It shrinks with the total and goes away at 0.
 *
 * What the merchant left out by hand (a balance removed or lowered) stays out: only a real rise of the total is added, as a
 * fixed payment, because one that follows would take the left-out part back on the next change.
 */
export function followPurchase<T extends PaymentValue>(payments: readonly T[], total: number | null, dates: PurchaseDates, previous: PreviousPlan = {}): Array<T | PaymentValue> {
  const leftOut = previous.total == null ? 0 : Math.max(0, roundMoney(previous.total - payments.reduce((sum, p) => sum + p.amount, 0)));
  let left = total === null ? null : Math.max(0, roundMoney(total - payments.filter((p) => !follows(p)).reduce((sum, p) => sum + p.amount, 0)));
  const deposits = new Map<T, number>();
  for (const p of payments) {
    if (left === null || !follows(p) || p.depositPercent === null) continue;
    const amount = Math.min(left, roundMoney((total! * p.depositPercent) / 100));
    deposits.set(p, amount);
    left = roundMoney(left - amount);
  }
  const next: Array<T | PaymentValue> = payments.map((p) => {
    if (!follows(p)) return p;
    let amount = p.amount;
    if (left !== null) {
      amount = deposits.get(p) ?? left;
      // Only one balance takes what is left.
      if (p.depositPercent === null) left = 0;
    }
    return { ...p, dueDate: dueDateOf(p.dueRule!, p.dueOffsetDays, dates), amount };
  });
  if (left === null) return next;
  const owed = roundMoney(left - leftOut);
  if (owed > 0 && payments.some((p) => p.fromTerms)) {
    const rule = payments.find(isTermsBalance) ?? previous.payments?.find(isTermsBalance);
    const dueRule = rule?.dueRule ?? 'ON_ORDER';
    const dueOffsetDays = rule?.dueOffsetDays ?? null;
    next.push({ label: 'BALANCE', dueDate: dueDateOf(dueRule, dueOffsetDays, dates), amount: owed, paidDate: null, fromTerms: leftOut === 0, dueRule, dueOffsetDays, depositPercent: null });
  }
  // An added balance goes away at 0. The original one stays, so it can grow again on its own due rule.
  const original = payments.some((p) => p.depositPercent === 100) ? undefined : next.find(isTermsBalance);
  return next.filter((p) => !(follows(p) && isTermsBalance(p) && p.amount === 0 && p !== original));
}

/** The payments of a new purchase. Empty without terms or a known total: nothing is made up. */
export function paymentsFromTerms(terms: Omit<SupplierTermsValue, 'supplierName'> | null, total: number | null, dates: PurchaseDates): PaymentValue[] {
  if (terms === null || total === null || total <= 0) return [];
  const base = { dueDate: null, amount: 0, paidDate: null, fromTerms: true };
  const built: PaymentValue[] = [];
  if (terms.depositPercent > 0) built.push({ ...base, label: 'DEPOSIT', dueRule: 'ON_ORDER', dueOffsetDays: null, depositPercent: terms.depositPercent });
  if (terms.depositPercent < 100) built.push({ ...base, label: 'BALANCE', dueRule: terms.balanceDue, dueOffsetDays: terms.balanceDue === 'DAYS_AFTER_ARRIVAL' ? (terms.balanceDays ?? 0) : null, depositPercent: null });
  return followPurchase(built, total, dates);
}

/** A payment the merchant typed. */
export const typedPayment = (input: Omit<PaymentInput, 'id'>): PaymentValue => ({ label: input.label, dueDate: input.dueDate, amount: input.amount, paidDate: null, fromTerms: false, dueRule: null, dueOffsetDays: null, depositPercent: null });

export type MergeProblem = 'UNKNOWN_PAYMENT' | 'PAID_PAYMENT';

/**
 * The full list the merchant sent against what is stored. A payment sent back untouched keeps everything, including its link to
 * the terms; one that was really changed is fixed by hand from then on; one left out is removed. A paid one can be neither.
 */
export function mergePayments(stored: readonly StoredPayment[], sent: readonly PaymentInput[]): { payments: Array<PaymentValue & { id?: string }> } | { problem: MergeProblem } {
  const byId = new Map(stored.map((p) => [p.id, p]));
  const kept = new Set<string>();
  const payments: Array<PaymentValue & { id?: string }> = [];
  for (const input of sent) {
    if (input.id === undefined) {
      payments.push(typedPayment(input));
      continue;
    }
    const current = byId.get(input.id);
    if (!current || kept.has(input.id)) return { problem: 'UNKNOWN_PAYMENT' };
    kept.add(input.id);
    const same = current.label === input.label && current.dueDate === input.dueDate && current.amount === input.amount;
    if (same) payments.push(current);
    else if (current.paidDate !== null) return { problem: 'PAID_PAYMENT' };
    // The due rule is kept as a record: a balance added later is due the same way.
    else payments.push({ ...current, label: input.label, dueDate: input.dueDate, amount: input.amount, fromTerms: false });
  }
  if (stored.some((p) => p.paidDate !== null && !kept.has(p.id))) return { problem: 'PAID_PAYMENT' };
  return { payments };
}

const NEXT: Record<PurchaseStatus, readonly PurchaseStatus[]> = {
  PLANNED: ['ORDERED', 'RECEIVED', 'CANCELLED'],
  ORDERED: ['RECEIVED', 'CANCELLED'],
  RECEIVED: [],
  CANCELLED: [],
};
export const canChangeStatus = (from: PurchaseStatus, to: PurchaseStatus) => NEXT[from].includes(to);
/** How many planned and ordered purchases one store can have at a time. */
export const MAX_OPEN_PURCHASES = 500;

export const isOpen = (status: PurchaseStatus) => status === 'PLANNED' || status === 'ORDERED';

/** True for an open purchase that costs something, or may, with no payment on it and no word from the merchant that there is none. */
export const lacksPaymentPlan = (p: { status: PurchaseStatus; lines: ReadonlyArray<{ units: number; unitCost: number | null }>; payments: readonly unknown[]; paymentsDeclined: boolean }) =>
  isOpen(p.status) && p.payments.length === 0 && !p.paymentsDeclined && purchaseTotal(p.lines) !== 0;
