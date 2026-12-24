/**
 * What the cash forecast pays for stock: the unpaid payments of the merchant's purchases and, when asked, the buying plan's
 * suggested orders on each supplier's own terms. What has no date or no known amount is counted apart, never guessed.
 */
import { addDateDays } from '../../lib/store-dates.js';
import { lacksPaymentPlan, paymentsFromTerms, purchaseTotal, type PlanItem, type PlanSupplier, type PurchaseConverter, type PurchaseRow } from '../inventory/index.js';
import type { CashStockPayment } from './cash-forecast.js';

type OpenPurchase = Pick<PurchaseRow, 'id' | 'supplierName' | 'status' | 'currencyCode' | 'paymentsDeclined' | 'lines' | 'payments'>;

export interface CashStock {
  payments: CashStockPayment[];
  /** Payments that wait for a due date or an arrival date. */
  undated: number;
  /** Purchases, received ones included, whose payments are not known. */
  withoutPayments: number;
  /** Suggested orders without payment terms, or without a full cost. */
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

/**
 * The buying plan as orders to pay for. The plan's units belong to the order date beside them, so each supplier gets one order
 * per order date (today when that has passed), paid on the supplier's terms. An order with a product of unknown cost, or
 * without terms, is counted and left out; the supplier's other orders stay.
 */
export function suggestedCash(plan: { suppliers: ReadonlyArray<Pick<PlanSupplier, 'supplierName' | 'terms' | 'items'>> }, today: string): CashStock {
  const out: CashStock = { payments: [], undated: 0, withoutPayments: 0, suggestedWithoutTerms: 0, suggestedWithoutCost: 0 };
  for (const { supplierName, terms, items } of plan.suppliers) {
    const orders = new Map<string, PlanItem[]>();
    for (const item of items) {
      if (item.suggestedUnits <= 0) continue;
      const orderDate = item.orderBy !== null && item.orderBy > today ? item.orderBy : today;
      orders.set(orderDate, [...(orders.get(orderDate) ?? []), item]);
    }
    for (const [orderDate, ordered] of [...orders].sort(([a], [b]) => a.localeCompare(b))) {
      const total = purchaseTotal(ordered.map((item) => ({ units: item.suggestedUnits, unitCost: item.unitCost })));
      if (total === 0) continue;
      if (total === null) out.suggestedWithoutCost += 1;
      if (terms === null) out.suggestedWithoutTerms += 1;
      if (total === null || terms === null) continue;
      // The order is complete when its slowest item is in.
      const leadDays = ordered.flatMap((item) => (item.orderBy !== null && item.arrivesBy !== null ? [daysBetween(item.orderBy, item.arrivesBy)] : []));
      const expectedArrivalDate = leadDays.length === 0 ? null : addDateDays(orderDate, Math.max(...leadDays));
      for (const payment of paymentsFromTerms(terms, total, { orderDate, expectedArrivalDate, receivedDate: null })) {
        if (payment.amount <= 0) continue;
        if (payment.dueDate === null) out.undated += 1;
        else out.payments.push({ purchaseId: null, supplierName, label: payment.label, dueDate: payment.dueDate, amount: payment.amount, suggested: true });
      }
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
