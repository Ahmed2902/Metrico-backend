/**
 * What the cash forecast pays for stock: the unpaid payments of the merchant's purchases and, when asked, the buying plan's
 * suggested orders on each supplier's own terms. What has no date or no known amount is counted apart, never guessed.
 */
import { addDateDays } from '../../lib/store-dates.js';
import { lacksPaymentPlan, paymentsFromTerms, type BuyingPlan, type PurchaseConverter, type PurchaseRow } from '../inventory/index.js';
import type { CashStockPayment } from './cash-forecast.js';

type OpenPurchase = Pick<PurchaseRow, 'id' | 'supplierName' | 'status' | 'currencyCode' | 'paymentsDeclined' | 'lines' | 'payments'>;

export interface CashStock {
  payments: CashStockPayment[];
  /** Payments that wait for a due date or an arrival date. */
  undated: number;
  /** Open purchases whose payments are not known. */
  withoutPayments: number;
  /** Suppliers with suggested stock that has no payment terms, or no full cost. */
  suggestedWithoutTerms: number;
  suggestedWithoutCost: number;
}

const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** Unpaid payments of every purchase that is not cancelled. There are no rates for days ahead, so a later payment uses today's. */
export async function purchaseCash(purchases: readonly OpenPurchase[], today: string, currency: string, convert: PurchaseConverter): Promise<CashStock> {
  const out: CashStock = { payments: [], undated: 0, withoutPayments: 0, suggestedWithoutTerms: 0, suggestedWithoutCost: 0 };
  for (const purchase of purchases) {
    if (purchase.status === 'CANCELLED') continue;
    if (lacksPaymentPlan(purchase)) out.withoutPayments += 1;
    for (const payment of purchase.payments) {
      if (payment.paidDate !== null || payment.amount <= 0) continue;
      const { dueDate, label } = payment;
      if (dueDate === null) {
        out.undated += 1;
        continue;
      }
      const amount = purchase.currencyCode === currency ? payment.amount : await convert(payment.amount, purchase.currencyCode, currency, dueDate > today ? today : dueDate);
      out.payments.push({ purchaseId: purchase.id, supplierName: purchase.supplierName, label, dueDate, amount, suggested: false });
    }
  }
  return out;
}

/** The buying plan as one order per supplier, placed on the first day it is needed (today when that has passed) and paid on the supplier's terms. */
export function suggestedCash(plan: Pick<BuyingPlan, 'suppliers'>, today: string): CashStock {
  const out: CashStock = { payments: [], undated: 0, withoutPayments: 0, suggestedWithoutTerms: 0, suggestedWithoutCost: 0 };
  for (const supplier of plan.suppliers) {
    const items = supplier.items.filter((item) => item.suggestedUnits > 0);
    if (items.length === 0 || supplier.suggestedCost === 0) continue;
    if (supplier.suggestedCost === null) out.suggestedWithoutCost += 1;
    if (supplier.terms === null) out.suggestedWithoutTerms += 1;
    if (supplier.suggestedCost === null || supplier.terms === null) continue;
    const first = items.flatMap((item) => item.orderBy ?? []).sort()[0];
    const orderDate = first !== undefined && first > today ? first : today;
    // The order is complete when its slowest item is in.
    const leadDays = items.flatMap((item) => (item.orderBy !== null && item.arrivesBy !== null ? [daysBetween(item.orderBy, item.arrivesBy)] : []));
    const expectedArrivalDate = leadDays.length === 0 ? null : addDateDays(orderDate, Math.max(...leadDays));
    for (const payment of paymentsFromTerms(supplier.terms, supplier.suggestedCost, { orderDate, expectedArrivalDate, receivedDate: null })) {
      if (payment.amount <= 0) continue;
      if (payment.dueDate === null) out.undated += 1;
      else out.payments.push({ purchaseId: null, supplierName: supplier.supplierName, label: payment.label, dueDate: payment.dueDate, amount: payment.amount, suggested: true });
    }
  }
  return out;
}

/** The balance moved to today by the supplier payments made after its date: the only movements Metrico really knows. Null when one cannot be converted. */
export async function balanceToday(balance: { amount: number; asOfDate: string }, paid: ReadonlyArray<{ amount: number; currencyCode: string; paidDate: string }>, today: string, currency: string, convert: PurchaseConverter): Promise<{ amount: number | null; paidSince: number | null; payments: number }> {
  let paidSince = 0;
  let payments = 0;
  for (const payment of paid) {
    if (payment.paidDate <= balance.asOfDate || payment.paidDate > today || payment.amount === 0) continue;
    payments += 1;
    const amount = payment.currencyCode === currency ? payment.amount : await convert(payment.amount, payment.currencyCode, currency, payment.paidDate);
    if (amount === null) return { amount: null, paidSince: null, payments };
    paidSince += amount;
  }
  return { amount: balance.amount - paidSince, paidSince, payments };
}
