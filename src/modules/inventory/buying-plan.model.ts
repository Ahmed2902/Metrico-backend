/**
 * The stock buying plan: what to order, from whom, by when and for how much. Pure: the variant forecasts, the unit costs, the
 * supplier terms and the open purchases go in. A number that cannot be worked out is null with a reason, never 0.
 */
import { addDateDays } from '../../lib/store-dates.js';
import type { Forecast, ReorderStatus } from './forecast.model.js';
import { orderAdvice, orderReason } from './order-advice.js';
import { isOpen, roundMoney, supplierKeyOf, type PurchaseStatus, type SupplierTermsValue } from './purchase.model.js';

/** `dueNext30Days` looks this far ahead. */
export const DUE_SOON_DAYS = 30;

export interface PlanVariant {
  variantId: string;
  product: { id: string; title: string };
  variant: { title: string | null; sku: string | null };
  supplier: string | null;
  forecast: Forecast;
}

export interface PlanItem {
  variantId: string;
  productId: string;
  productTitle: string;
  variantTitle: string | null;
  sku: string | null;
  available: number | null;
  incoming: number | null;
  onOrder: number;
  unitsPerDay: number | null;
  stockOutDate: string | null;
  status: ReorderStatus;
  orderBy: string | null;
  arrivesBy: string | null;
  suggestedUnits: number;
  unitCost: number | null;
  lineCost: number | null;
  reason: string;
}

export interface CostSum {
  suggestedCost: number | null;
  knownCost: number;
  unitsWithoutCost: number;
}

export interface PlanSupplier extends CostSum {
  supplierName: string | null;
  terms: SupplierTermsValue | null;
  orderBy: string | null;
  items: PlanItem[];
}

/** An unpaid payment, with its amount in the store currency (null when it could not be converted). */
export interface PlanPayment {
  status: PurchaseStatus;
  dueDate: string | null;
  amount: number | null;
  currency: string;
}

const variantTitle = (title: string | null) => (title === null || title === 'Default Title' || title === 'Default' ? null : title);

export function sumCosts(items: readonly PlanItem[]): CostSum {
  let knownCost = 0;
  let unitsWithoutCost = 0;
  for (const item of items) {
    if (item.suggestedUnits === 0) continue;
    if (item.lineCost === null) unitsWithoutCost += item.suggestedUnits;
    else knownCost += item.lineCost;
  }
  knownCost = roundMoney(knownCost);
  return { suggestedCost: unitsWithoutCost > 0 ? null : knownCost, knownCost, unitsWithoutCost };
}

/** The variants worth showing: something to order, or a stock position that already needs attention. */
export function planItem(v: PlanVariant, unitCost: number | null, coverDays: number, today: string): PlanItem | null {
  const f = v.forecast;
  const advice = orderAdvice(f, coverDays);
  if (f.status === null || advice === null || (advice.units === 0 && f.status === 'OK')) return null;
  return {
    variantId: v.variantId,
    productId: v.product.id,
    productTitle: v.product.title,
    variantTitle: variantTitle(v.variant.title),
    sku: v.variant.sku,
    available: f.stock!.available,
    incoming: f.stock!.incoming,
    onOrder: (f.onOrder?.ordered ?? 0) + (f.onOrder?.planned ?? 0),
    unitsPerDay: f.unitsPerDay,
    stockOutDate: f.stockOutDate,
    status: f.status,
    orderBy: f.reorderDate,
    arrivesBy: f.reorderDate === null ? null : addDateDays(f.reorderDate, f.planning.leadTimeDays),
    suggestedUnits: advice.units,
    unitCost,
    lineCost: unitCost === null ? null : roundMoney(advice.units * unitCost),
    reason: orderReason(advice, f, coverDays, today),
  };
}

const byOrderDate = (a: { orderBy: string | null }, b: { orderBy: string | null }) => (a.orderBy ?? '9999').localeCompare(b.orderBy ?? '9999');

/** Unpaid payments due within 30 days, overdue ones included. Unknown when one has no date or no exchange rate. */
export function dueSoon(payments: readonly PlanPayment[], today: string, storeCurrency: string): { amount: number | null; reason: string | null } {
  const until = addDateDays(today, DUE_SOON_DAYS);
  const live = payments.filter((p) => p.status !== 'CANCELLED' && p.amount !== 0);
  const undated = live.filter((p) => p.dueDate === null).length;
  if (undated > 0) return { amount: null, reason: `${undated === 1 ? 'One payment has' : `${undated} payments have`} no due date yet. Enter the expected arrival date, or a due date, on the purchase.` };
  const due = live.filter((p) => p.dueDate! <= until);
  const unconverted = due.find((p) => p.amount === null);
  if (unconverted) return { amount: null, reason: `A payment in ${unconverted.currency} could not be converted to ${storeCurrency}: there is no exchange rate for it.` };
  return { amount: roundMoney(due.reduce((sum, p) => sum + p.amount!, 0)), reason: null };
}

export function buildBuyingPlan(input: {
  currency: string;
  today: string;
  coverDays: number;
  variants: readonly PlanVariant[];
  /** What one unit costs from the supplier, in the store currency. Missing or null is unknown. */
  unitCosts: ReadonlyMap<string, number | null>;
  terms: ReadonlyMap<string, SupplierTermsValue>;
  purchases: ReadonlyArray<{ status: PurchaseStatus }>;
  payments: readonly PlanPayment[];
  truncated: { shown: number; total: number } | null;
}) {
  const groups = new Map<string, { supplierName: string | null; terms: SupplierTermsValue | null; items: PlanItem[] }>();
  const notPlanned: Array<{ variantId: string; productTitle: string; variantTitle: string | null; reason: string }> = [];
  const all: PlanItem[] = [];
  for (const v of input.variants) {
    if (v.forecast.status === null) {
      notPlanned.push({ variantId: v.variantId, productTitle: v.product.title, variantTitle: variantTitle(v.variant.title), reason: v.forecast.reason ?? 'There is no forecast for this variant.' });
      continue;
    }
    const item = planItem(v, input.unitCosts.get(v.variantId) ?? null, input.coverDays, input.today);
    if (item === null) continue;
    all.push(item);
    const key = supplierKeyOf(v.supplier);
    const terms = key === null ? null : (input.terms.get(key) ?? null);
    const group = groups.get(key ?? '') ?? { supplierName: key === null ? null : (terms?.supplierName ?? v.supplier!.trim()), terms, items: [] };
    group.items.push(item);
    groups.set(key ?? '', group);
  }
  const suppliers: PlanSupplier[] = [...groups.values()].map((g) => {
    const items = [...g.items].sort((a, b) => byOrderDate(a, b) || (a.stockOutDate ?? '9999').localeCompare(b.stockOutDate ?? '9999') || a.productTitle.localeCompare(b.productTitle) || a.variantId.localeCompare(b.variantId));
    return { supplierName: g.supplierName, terms: g.terms, orderBy: items[0]!.orderBy, ...sumCosts(items), items };
  });
  suppliers.sort((a, b) => byOrderDate(a, b) || (a.supplierName ?? '\uffff').localeCompare(b.supplierName ?? '\uffff'));
  const due = dueSoon(input.payments, input.today, input.currency);
  return {
    currency: input.currency,
    today: input.today,
    coverDays: input.coverDays,
    totals: { ...sumCosts(all), openPurchases: input.purchases.filter((p) => isOpen(p.status)).length, dueNext30Days: due.amount, dueNext30DaysReason: due.reason },
    suppliers,
    notPlanned,
    truncated: input.truncated,
  };
}
export type BuyingPlan = ReturnType<typeof buildBuyingPlan>;
