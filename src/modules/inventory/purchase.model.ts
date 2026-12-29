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

/** Half a cent goes up. The value is cleaned first, because 8.165 is stored as a little less than that. */
export const roundMoney = (value: number) => Math.round(Number((value * 100).toFixed(6))) / 100;

/** "Nile  Textiles " and "nile textiles" are one supplier. Null for no supplier. */
export function supplierKeyOf(name: string | null | undefined): string | null {
  const key = (name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return key === '' ? null : key;
}

export const lineCost = (line: { units: number; unitCost: number | null }) => (line.unitCost === null ? null : roundMoney(line.units * line.unitCost));

export interface ExtraCosts {
  freightAmount?: number | null | undefined;
  customsAmount?: number | null | undefined;
}
/** Freight and customs. They are part of what the order costs, and of what a unit costs (docs/COST_MODEL.md). */
export const extraCosts = (p: ExtraCosts) => roundMoney((p.freightAmount ?? 0) + (p.customsAmount ?? 0));

/** The goods plus freight and customs. Null as soon as one line has no cost: a part of the total is not the total. */
export function purchaseTotal(lines: ReadonlyArray<{ units: number; unitCost: number | null }>, extra: ExtraCosts = {}): number | null {
  let total = extraCosts(extra);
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

/** A balance that came from the terms, also after it was paid or edited. */
const isTermsBalance = (p: PaymentValue) => p.dueRule !== null && p.depositPercent === null;

/** What the purchase remembers about its payments, so they are worked out from it and never from the step before. */
export interface PaymentPlan {
  /** The part of the total the merchant decided not to have a payment for, by removing or lowering one. */
  leftOut: number;
  /** When a balance is due, copied from the supplier's terms. Null when the payments were not built from terms. */
  balanceRule: { dueRule: BalanceDue; dueOffsetDays: number | null } | null;
  /** Freight and customs in the total. A deposit is a share of the goods, not of these. */
  extra?: number;
}
export const NO_PLAN: PaymentPlan = { leftOut: 0, balanceRule: null };

const sumOf = (payments: readonly PaymentValue[]) => roundMoney(payments.reduce((sum, p) => sum + p.amount, 0));

/**
 * Works out the unpaid payments from terms again. The balance is the total less everything paid, everything fixed by hand, the
 * unpaid deposit and what the merchant left out, never below 0. With no known total the amounts stay as they were last known;
 * the dates still follow.
 *
 * When nothing unpaid can take what is left (the balance was paid before the total rose), one more balance is added on the due
 * rule of the terms, or on the order date when there was only a deposit. That is also so when the merchant edited or replaced every
 * payment. It shrinks with the total and goes away at 0. The same total therefore always gives the same payments, whatever it was
 * in between. An empty list stays empty: the merchant said there is nothing to pay, or nobody knows yet.
 */
export function followPurchase<T extends PaymentValue>(payments: readonly T[], total: number | null, dates: PurchaseDates, plan: PaymentPlan = NO_PLAN): Array<T | PaymentValue> {
  let left = total === null ? null : Math.max(0, roundMoney(total - sumOf(payments.filter((p) => !follows(p)))));
  const deposits = new Map<T, number>();
  for (const p of payments) {
    if (left === null || !follows(p) || p.depositPercent === null) continue;
    const amount = Math.min(left, roundMoney((Math.max(0, total! - (plan.extra ?? 0)) * p.depositPercent) / 100));
    deposits.set(p, amount);
    left = roundMoney(left - amount);
  }
  if (left !== null) left = Math.max(0, roundMoney(left - plan.leftOut));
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
  if (left > 0 && payments.length > 0 && (plan.balanceRule !== null || payments.some((p) => p.dueRule !== null))) {
    const { dueRule, dueOffsetDays } = plan.balanceRule ?? { dueRule: 'ON_ORDER' as const, dueOffsetDays: null };
    next.push({ label: 'BALANCE', dueDate: dueDateOf(dueRule, dueOffsetDays, dates), amount: left, paidDate: null, fromTerms: true, dueRule, dueOffsetDays, depositPercent: null });
  }
  // The balance of the terms is shown at 0 too: it comes first, or right after its deposit. One that only takes a rise is not.
  const firstOther = next.findIndex((p) => p.depositPercent === null || p.depositPercent >= 100);
  const ofTheTerms = plan.balanceRule === null || plan.leftOut > 0 ? undefined : next[firstOther];
  const shown = next.filter((p) => !(follows(p) && isTermsBalance(p) && p.amount === 0 && p !== ofTheTerms));
  // The only payment stays, also at 0: without it a later rise would have nothing to follow.
  return shown.length > 0 ? shown : next.slice(0, 1);
}

/** The total the payments were last worked out from, for when it is no longer known. */
export const lastKnownTotal = (payments: readonly PaymentValue[], plan: PaymentPlan) => roundMoney(sumOf(payments) + plan.leftOut);

/**
 * What is left out after the merchant sent a payment list. A list with the same amounts changes nothing. While a balance
 * still follows the purchase it takes up whatever the merchant changes, so the left-out part can only shrink, when a payment is
 * added for it. Otherwise it is the total less the payments. When the total changes in the same edit the lower of the two counts:
 * a rise is not something the merchant left out, and payments typed for a lower total leave nothing out.
 */
export function leftOutAfterEdit(input: { stored: readonly PaymentValue[]; edited: readonly PaymentValue[]; plan: PaymentPlan; totalBefore: number | null; total: number | null; dates: PurchaseDates }): number {
  const { stored, edited, plan } = input;
  // Only dates or labels changed, or nothing did.
  const amountsOf = (list: readonly PaymentValue[]) => list.map((p) => p.amount).sort((a, b) => a - b).join();
  if (amountsOf(edited) === amountsOf(stored)) return plan.leftOut;
  const before = input.totalBefore ?? (stored.length > 0 ? lastKnownTotal(stored, plan) : null);
  const missing = (total: number) => {
    // Deposits follow the total first; no balance is added while measuring.
    const followed = followPurchase(edited, total, input.dates, { ...plan, leftOut: Number.MAX_SAFE_INTEGER });
    const balances = edited.filter((p) => follows(p) && isTermsBalance(p));
    return Math.max(0, roundMoney(total - sumOf(followed) - sumOf(balances)));
  };
  if (edited.some((p) => follows(p) && isTermsBalance(p))) return before === null ? plan.leftOut : Math.min(plan.leftOut, missing(before));
  const known = [before, input.total].filter((total) => total !== null);
  return known.length === 0 ? 0 : Math.min(...known.map(missing));
}

/** The payments of a new purchase. Empty without terms or a known total: nothing is made up. */
export function paymentsFromTerms(terms: Omit<SupplierTermsValue, 'supplierName'> | null, total: number | null, dates: PurchaseDates, extra = 0): PaymentValue[] {
  if (terms === null || total === null || total <= 0) return [];
  const base = { dueDate: null, amount: 0, paidDate: null, fromTerms: true };
  const built: PaymentValue[] = [];
  const balanceRule = balanceRuleOf(terms);
  if (terms.depositPercent > 0) built.push({ ...base, label: 'DEPOSIT', dueRule: 'ON_ORDER', dueOffsetDays: null, depositPercent: terms.depositPercent });
  if (terms.depositPercent < 100) built.push({ ...base, label: 'BALANCE', ...balanceRule, depositPercent: null });
  return followPurchase(built, total, dates, { leftOut: 0, balanceRule, extra });
}

/** With everything asked as a deposit there is no balance, but a later rise still needs a date: the order date, like the deposit. */
export const balanceRuleOf = (terms: Omit<SupplierTermsValue, 'supplierName'>): NonNullable<PaymentPlan['balanceRule']> =>
  terms.depositPercent >= 100 ? { dueRule: 'ON_ORDER', dueOffsetDays: null } : { dueRule: terms.balanceDue, dueOffsetDays: terms.balanceDue === 'DAYS_AFTER_ARRIVAL' ? (terms.balanceDays ?? 0) : null };

/** A payment the merchant typed. */
export const typedPayment = (input: Omit<PaymentInput, 'id'> & { paidDate?: string | null | undefined }): PaymentValue => ({ label: input.label, dueDate: input.dueDate, amount: input.amount, paidDate: input.paidDate ?? null, fromTerms: false, dueRule: null, dueOffsetDays: null, depositPercent: null });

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
    // The due rule is kept as a record that this one came from the terms.
    else payments.push({ ...current, label: input.label, dueDate: input.dueDate, amount: input.amount, fromTerms: false });
  }
  if (stored.some((p) => p.paidDate !== null && !kept.has(p.id))) return { problem: 'PAID_PAYMENT' };
  return { payments };
}

/**
 * The total less every payment, paid ones included. Above 0: that much has no payment. Below 0: the payments are more than the
 * total. Null when the total is unknown, or when there are no payments and the merchant has not said there is nothing to pay.
 */
export function paymentsDifference(p: { lines: ReadonlyArray<{ units: number; unitCost: number | null }>; payments: ReadonlyArray<{ amount: number }>; paymentsDeclined: boolean } & ExtraCosts): number | null {
  const total = purchaseTotal(p.lines, p);
  if (total === null || (p.payments.length === 0 && !p.paymentsDeclined)) return null;
  return roundMoney(total - p.payments.reduce((sum, payment) => sum + payment.amount, 0));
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

/** True for a purchase that costs something, or may, with no payment on it and no word from the merchant that there is none. Receiving it does not make that known. */
export const lacksPaymentPlan = (p: { status: PurchaseStatus; lines: ReadonlyArray<{ units: number; unitCost: number | null }>; payments: readonly unknown[]; paymentsDeclined: boolean } & ExtraCosts) =>
  p.status !== 'CANCELLED' && p.payments.length === 0 && !p.paymentsDeclined && purchaseTotal(p.lines, p) !== 0;
