/**
 * The stock buying plan: what to order, from whom, by when and for how much. Pure: the variant forecasts, the unit costs, the
 * supplier terms and the open purchases go in. A number that cannot be worked out is null with a reason, never 0.
 */
import { addDateDays } from '../../lib/store-dates.js';
import type { Forecast, ReorderStatus } from './forecast.model.js';
import { lateOrderNote, orderAdvice, orderReason } from './order-advice.js';
import { isOpen, lacksPaymentPlan, roundMoney, supplierKeyOf, type PurchaseStatus, type SupplierTermsValue } from './purchase.model.js';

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

/** What the plan reads of a purchase that is open or still has something to pay. */
export interface PlanPurchase {
  status: PurchaseStatus;
  currencyCode: string;
  paymentsDeclined: boolean;
  lines: ReadonlyArray<{ units: number; unitCost: number | null }>;
  payments: ReadonlyArray<{ dueDate: string | null; amount: number; paidDate: string | null }>;
}

export interface DueSoon {
  amount: number | null;
  reason: string | null;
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

/** The variants worth showing: something to order, a stock position that needs attention, or an order that should have arrived and may be counted twice. */
export function planItem(v: PlanVariant, unitCost: number | null, coverDays: number, today: string, listDays?: number): PlanItem | null {
  const f = v.forecast;
  const advice = orderAdvice(f, coverDays, today, listDays);
  if (f.status === null || advice === null || (advice.unitsToday === 0 && advice.units === 0 && f.status === 'OK' && lateOrderNote(f, today) === null)) return null;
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

const some = (count: number, one: string, many: string) => (count === 1 ? one : `${count} ${many}`);

/**
 * Unpaid payments due within 30 days, overdue ones included, in the store currency. Unknown, with every reason, when a purchase
 * has no payment plan, a payment has no date or there is no exchange rate. `convert` runs once per currency and day; there are
 * no rates for days still ahead, so a later payment uses today's.
 */
export async function dueSoon(purchases: readonly PlanPurchase[], today: string, storeCurrency: string, convert: (amount: number, from: string, to: string, date: string) => Promise<number | null>): Promise<DueSoon> {
  const until = addDateDays(today, DUE_SOON_DAYS);
  const live = purchases.filter((p) => p.status !== 'CANCELLED');
  const unpaid = live.flatMap((p) => p.payments.filter((x) => x.paidDate === null && x.amount > 0).map((x) => ({ ...x, currency: p.currencyCode, open: isOpen(p.status) })));
  const reasons: string[] = [];
  const unplanned = live.filter(lacksPaymentPlan).length;
  if (unplanned > 0) reasons.push(`${some(unplanned, 'One purchase has', 'purchases have')} no payment plan, because a cost or the supplier’s terms were not known. Enter the payments on ${unplanned === 1 ? 'the' : 'each'} purchase.`);
  const undated = unpaid.filter((p) => p.dueDate === null);
  const undatedOpen = undated.filter((p) => p.open).length;
  if (undatedOpen > 0) reasons.push(`${some(undatedOpen, 'One payment has', 'payments have')} no due date yet. Enter the expected arrival date, or a due date, on ${undatedOpen === 1 ? 'the purchase' : 'each purchase'}.`);
  const undatedClosed = undated.length - undatedOpen;
  if (undatedClosed > 0) reasons.push(`${some(undatedClosed, 'One payment on a received purchase has', 'payments on received purchases have')} no due date. Enter ${undatedClosed === 1 ? 'one' : 'the dates'}, or mark ${undatedClosed === 1 ? 'it' : 'them'} paid.`);
  if (reasons.length > 0) return { amount: null, reason: reasons.join(' ') };

  const groups = new Map<string, { currency: string; date: string; amount: number }>();
  for (const p of unpaid) {
    if (p.dueDate! > until) continue;
    const date = p.dueDate! > today ? today : p.dueDate!;
    const group = groups.get(`${p.currency}:${date}`) ?? { currency: p.currency, date, amount: 0 };
    group.amount += p.amount;
    groups.set(`${p.currency}:${date}`, group);
  }
  let amount = 0;
  for (const group of groups.values()) {
    const converted = group.currency === storeCurrency ? group.amount : await convert(roundMoney(group.amount), group.currency, storeCurrency, group.date);
    if (converted === null) return { amount: null, reason: `A payment in ${group.currency} could not be converted to ${storeCurrency}: there is no exchange rate for it.` };
    amount += converted;
  }
  return { amount: roundMoney(amount), reason: null };
}

export function buildBuyingPlan(input: {
  currency: string;
  today: string;
  coverDays: number;
  /** Also list orders due up to this many days ahead. Left out: only those inside the cover period. */
  listDays?: number | undefined;
  variants: readonly PlanVariant[];
  /** What one unit costs from the supplier, in the store currency. Missing or null is unknown. */
  unitCosts: ReadonlyMap<string, number | null>;
  terms: ReadonlyMap<string, SupplierTermsValue>;
  purchases: ReadonlyArray<{ status: PurchaseStatus }>;
  due: DueSoon;
  truncated: { shown: number; total: number } | null;
}) {
  const groups = new Map<string, { supplierName: string | null; terms: SupplierTermsValue | null; items: PlanItem[] }>();
  const notPlanned: Array<{ variantId: string; productTitle: string; variantTitle: string | null; reason: string }> = [];
  const all: PlanItem[] = [];
  for (const v of input.variants) {
    if (v.forecast.status === null) {
      const late = lateOrderNote(v.forecast, input.today);
      const reason = v.forecast.reason ?? 'There is no forecast for this variant.';
      notPlanned.push({ variantId: v.variantId, productTitle: v.product.title, variantTitle: variantTitle(v.variant.title), reason: late === null ? reason : `${reason} ${late}` });
      continue;
    }
    const item = planItem(v, input.unitCosts.get(v.variantId) ?? null, input.coverDays, input.today, input.listDays);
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
  const { due } = input;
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
