import { Prisma } from '../../generated/prisma/client.js';
import { vatOfBill, type Bill } from '../costs/index.js';
import { lineSales, shippingWithoutTax, type LineSalesRow } from '../shopify/index.js';

/** VAT collected from customers, VAT paid on purchases, and the difference (AHM-330, docs/VAT.md). Pure, no database. */
export const VAT_REPORT_FLAG = 'vat-report';

type Decimal = Prisma.Decimal;
type Amount = { toString(): string } | null;
const ZERO = new Prisma.Decimal(0);
const dec = (value: Amount | undefined) => (value === null || value === undefined ? null : new Prisma.Decimal(value.toString()));

export type VatOrderLine = Omit<LineSalesRow, 'order' | 'discountNet' | 'withoutTax'>;
export interface VatOrder {
  currencyCode: string;
  taxesIncluded: boolean | null;
  /** Everything the customer still pays, with shipping and tax. */
  currentTotalAmount: Amount;
  /** Shopify's tax of the order as it is now, after returns, shipping included. */
  currentTotalTaxAmount: Amount;
  currentShippingAmount: Amount;
  currentShippingTaxAmount: Amount;
  refunds: number;
  lines: VatOrderLine[];
}

export interface VatRate {
  /** The name of the tax in Shopify. */
  title: string | null;
  rate: number;
  /** Sales at this rate, without the VAT. */
  sales: number;
  vat: number;
}
export interface VatByRate {
  rates: VatRate[];
  shipping: { sales: number; vat: number } | null;
  withoutVat: { sales: number };
  /** Orders of which the VAT is known in total and not per rate. `sales` is null when an order's total is not known. */
  notSplit: { orders: number; sales: number | null; vat: number } | null;
}

interface RatePart {
  title: string | null;
  rate: number;
  sales: Decimal;
  vat: Decimal;
}
const PLAIN_AMOUNT = /^[0-9]{1,14}([.][0-9]{1,6})?$/;

/** The tax lines of a line with an amount. Null when one cannot be read, or has no rate: orders read before the rate was stored. */
function taxParts(taxLines: unknown, currencyCode: string): Array<{ title: string | null; rate: number; amount: Decimal }> | null {
  if (!Array.isArray(taxLines)) return null;
  const parts: Array<{ title: string | null; rate: number; amount: Decimal }> = [];
  for (const taxLine of taxLines as Array<{ title?: unknown; ratePercentage?: unknown; priceSet?: { shopMoney?: { amount?: unknown; currencyCode?: unknown } } } | null>) {
    const money = taxLine?.priceSet?.shopMoney;
    if (money?.currencyCode !== currencyCode || typeof money.amount !== 'string' || !PLAIN_AMOUNT.test(money.amount)) return null;
    const amount = new Prisma.Decimal(money.amount);
    if (amount.isZero()) continue;
    if (typeof taxLine?.ratePercentage !== 'number' || !Number.isFinite(taxLine.ratePercentage)) return null;
    parts.push({ title: typeof taxLine.title === 'string' && taxLine.title.trim() !== '' ? taxLine.title.trim() : null, rate: taxLine.ratePercentage, amount });
  }
  return parts;
}

/**
 * One order per rate, or null when that cannot be done to the cent. The parts must add up to Shopify's own tax of the order:
 * an order that does not is shown as "not split", never spread by a guess.
 */
function splitOrder(order: VatOrder, tax: Decimal, digits: number): { rates: RatePart[]; shipping: { sales: Decimal; vat: Decimal } | null; withoutVat: Decimal } | null {
  const smallest = new Prisma.Decimal(10).pow(-digits);
  const rates: RatePart[] = [];
  let withoutVat = ZERO;
  let counted = ZERO;
  let roundings = 1;
  for (const line of order.lines) {
    const parts = taxParts(line.taxLines, order.currencyCode);
    if (parts === null) return null;
    const value = lineSales({ ...line, discountNet: true, withoutTax: true, order: { currencyCode: order.currencyCode, taxesIncluded: order.taxesIncluded, currentTotalTaxAmount: order.currentTotalTaxAmount, _count: { refunds: order.refunds } } });
    if (value.productRevenue === null || value.refunds === null) return null;
    const sales = new Prisma.Decimal(value.productRevenue).minus(value.refunds);
    if (parts.length === 0) {
      withoutVat = withoutVat.plus(sales);
      continue;
    }
    let refunded = ZERO;
    for (const refund of line.refundLines) {
      const back = dec(refund.tax);
      if (back === null) return null;
      refunded = refunded.plus(back);
    }
    const before = parts.reduce((sum, part) => sum.plus(part.amount), ZERO);
    const left = before.minus(refunded);
    if (left.lt(smallest.negated().times(line.refundLines.length))) return null;
    // Several taxes on one line have the same base, so what went back came off each in proportion.
    let given = ZERO;
    parts.forEach((part, i) => {
      const vat = i === parts.length - 1 ? left.minus(given) : left.times(part.amount).div(before).toDecimalPlaces(digits);
      given = given.plus(vat);
      rates.push({ title: part.title, rate: part.rate, sales, vat });
    });
    counted = counted.plus(left);
    roundings += parts.length + line.refundLines.length;
  }

  const charged = dec(order.currentShippingAmount) ?? ZERO;
  const shippingTax = charged.isZero() ? ZERO : dec(order.currentShippingTaxAmount);
  if (shippingTax === null) return null;
  let shipping: { sales: Decimal; vat: Decimal } | null = null;
  if (!charged.isZero()) {
    const sales = shippingWithoutTax({ ...order, _count: { refunds: order.refunds } });
    if (sales === null) return null;
    if (shippingTax.isZero()) withoutVat = withoutVat.plus(sales);
    else shipping = { sales, vat: shippingTax };
  }
  const difference = tax.minus(counted).minus(shippingTax);
  if (difference.abs().gt(smallest.times(roundings))) return null;
  // Cents of rounding go to the largest part, so the parts are Shopify's total.
  if (!difference.isZero()) {
    const largest = [...rates, ...(shipping ? [shipping] : [])].sort((a, b) => b.vat.comparedTo(a.vat))[0];
    if (!largest) return null;
    largest.vat = largest.vat.plus(difference);
  }
  return { rates, shipping, withoutVat };
}

export interface VatCollected {
  /** Null while an order's tax is not read; `knownAmount` is then "at least". */
  amount: number | null;
  knownAmount: number;
  orders: number;
  unreadOrders: number;
}

export function vatByRate(orders: readonly VatOrder[], digits: number): VatByRate {
  const rates = new Map<string, RatePart>();
  const shipping = { charged: false, sales: ZERO, vat: ZERO };
  let withoutVat = ZERO;
  const notSplit = { orders: 0, sales: ZERO as Decimal | null, vat: ZERO };
  for (const order of orders) {
    const tax = dec(order.currentTotalTaxAmount);
    // Its VAT is not known at all: it is counted beside the total, in no row.
    if (tax === null) continue;
    const total = dec(order.currentTotalAmount);
    // Nothing is taxed on it now, whatever its lines once had.
    if (tax.isZero() && total !== null) {
      withoutVat = withoutVat.plus(total);
      continue;
    }
    const split = splitOrder(order, tax, digits);
    if (split === null) {
      notSplit.orders += 1;
      notSplit.vat = notSplit.vat.plus(tax);
      notSplit.sales = notSplit.sales === null || total === null ? null : notSplit.sales.plus(total.minus(tax));
      continue;
    }
    for (const part of split.rates) {
      const key = `${part.rate}:${part.title?.toLowerCase() ?? ''}`;
      const row = rates.get(key);
      rates.set(key, row ? { ...row, sales: row.sales.plus(part.sales), vat: row.vat.plus(part.vat) } : { ...part });
    }
    if (split.shipping) Object.assign(shipping, { charged: true, sales: shipping.sales.plus(split.shipping.sales), vat: shipping.vat.plus(split.shipping.vat) });
    withoutVat = withoutVat.plus(split.withoutVat);
  }
  const money = (value: Decimal) => value.toDecimalPlaces(digits).toNumber();
  return {
    rates: [...rates.values()].map((r) => ({ title: r.title, rate: r.rate, sales: money(r.sales), vat: money(r.vat) })).sort((a, b) => b.vat - a.vat || b.rate - a.rate),
    shipping: !shipping.charged ? null : { sales: money(shipping.sales), vat: money(shipping.vat) },
    withoutVat: { sales: money(withoutVat) },
    notSplit: notSplit.orders === 0 ? null : { orders: notSplit.orders, sales: notSplit.sales && money(notSplit.sales), vat: money(notSplit.vat) },
  };
}

/** Companies that take their fee themselves. An invoice may say it is about one of them. */
export const FEE_COMPANIES = { BOSTA: 'Bosta', PAYMOB: 'Paymob', KASHIER: 'Kashier' } as const;
export type FeeCompany = keyof typeof FEE_COMPANIES;
/** Ad platforms bill their spend, and may add VAT to it that their reports do not show. */
export const AD_COMPANIES = { META: 'Meta ads', TIKTOK: 'TikTok ads', GOOGLE_ADS: 'Google Ads' } as const;
export type AdCompany = keyof typeof AD_COMPANIES;
export type VatCompany = FeeCompany | AdCompany;
export const VAT_COMPANIES = [...Object.keys(FEE_COMPANIES), ...Object.keys(AD_COMPANIES)] as [VatCompany, ...VatCompany[]];
const NAMED: Array<[RegExp, VatCompany]> = [[/bosta/i, 'BOSTA'], [/paymob/i, 'PAYMOB'], [/kashier/i, 'KASHIER'], [/tiktok/i, 'TIKTOK'], [/google ads/i, 'GOOGLE_ADS'], [/\b(meta|facebook|instagram)\b/i, 'META']];
/** The company a name is about, for an invoice that does not say. */
export const vatCompanyIn = (name: string): VatCompany | null => NAMED.find(([pattern]) => pattern.test(name))?.[1] ?? null;
export type VatMissing = 'NOT_SAID' | 'NO_EXCHANGE_RATE' | 'FEE_NOT_KNOWN';
export interface VatPaidItem {
  source: Bill['source'] | 'PURCHASE' | 'INVOICE' | 'COURIER' | 'PAYMENT_COMPANY' | 'AD_PLATFORM';
  id: string;
  name: string | null;
  group: string | null;
  usuallyNoVat: boolean;
  /** The latest day in the period, or the month of an old monthly cost. */
  date: string;
  /** How many bills of this expense are in the period. */
  bills: number;
  /** What was bought, in the store currency. Null: not known. An invoice entered for its VAT alone has none. */
  amount: number | null;
  vatPercent: number | null;
  /** `amount` is without the VAT. */
  vatOnTop: boolean;
  vat: number | null;
  missing: VatMissing | null;
  /** The old costs have no field for it. */
  canSay: boolean;
  /** Parcels or payments of `bills` whose fee or VAT is not known. `vat` is that of the rest. */
  unknownBills: number;
  /** An invoice only: the company whose own fees or ad bill it replaces this month. */
  covers: VatCompany | null;
}
/** The fees one company took in the period, in the store currency. */
export interface VatFees {
  company: FeeCompany;
  date: string;
  bills: number;
  amount: number | null;
  vat: number | null;
  vatPercent: number | null;
  vatOnTop: boolean;
  missing: VatMissing | null;
  unknownBills: number;
}
export interface VatPurchase {
  id: string;
  name: string | null;
  date: string;
  /** In the store currency. */
  amount: number | null;
  vat: number | null;
  /** The VAT is entered; it only could not be converted. */
  said: boolean;
}
export interface VatInvoiceRow {
  id: string;
  name: string;
  date: string;
  vat: number | null;
  covers: VatCompany | null;
}
/** What one ad platform spent in the period, in the store currency. */
export interface VatAds {
  company: AdCompany;
  date: string;
  /** The part that is known when not `complete`. */
  spend: number;
  complete: boolean;
  /** What the merchant said is added to the bill. Null: not said. */
  vatPercent: number | null;
}

export function vatPaidItems(input: { bills: readonly Bill[]; purchases: readonly VatPurchase[]; invoices: readonly VatInvoiceRow[]; fees?: readonly VatFees[]; ads?: readonly VatAds[] }, unit: number): VatPaidItem[] {
  const byBill = new Map<string, VatPaidItem>();
  for (const bill of input.bills) {
    const { vatPercent } = bill;
    const missing = vatPercent === null ? 'NOT_SAID' : vatPercent > 0 && bill.amount === null ? 'NO_EXCHANGE_RATE' : null;
    const vat = missing !== null ? null : vatPercent === 0 ? 0 : vatOfBill(bill.amount!, vatPercent!, bill.vatOnTop, unit);
    const key = `${bill.source}:${bill.id}`;
    const row = byBill.get(key);
    const add = (a: number | null, b: number | null) => (a === null || b === null ? null : Math.round((a + b) * unit) / unit);
    byBill.set(key, {
      source: bill.source, id: bill.id, name: bill.name, group: bill.group, usuallyNoVat: bill.usuallyNoVat, vatPercent, vatOnTop: bill.vatOnTop, canSay: bill.source === 'EXPENSE',
      date: row && row.date > bill.date ? row.date : bill.date,
      bills: (row?.bills ?? 0) + 1,
      amount: row ? add(row.amount, bill.amount) : bill.amount,
      vat: row ? add(row.vat, vat) : vat,
      missing: row?.missing ?? missing,
      unknownBills: (row?.unknownBills ?? 0) + (missing === null ? 0 : 1),
      covers: null,
    });
  }
  const purchases = input.purchases.map((p): VatPaidItem => ({
    source: 'PURCHASE', id: p.id, name: p.name, group: null, usuallyNoVat: false, date: p.date, bills: 1, amount: p.amount, vatPercent: null, vatOnTop: false, vat: p.vat, missing: p.vat !== null ? null : p.said ? 'NO_EXCHANGE_RATE' : 'NOT_SAID', canSay: true, unknownBills: p.vat === null ? 1 : 0, covers: null,
  }));
  const invoices = input.invoices.map((i): VatPaidItem => ({
    source: 'INVOICE', id: i.id, name: i.name, group: null, usuallyNoVat: false, date: i.date, bills: 1, amount: null, vatPercent: null, vatOnTop: false, vat: i.vat, missing: i.vat === null ? 'NO_EXCHANGE_RATE' : null, canSay: false, unknownBills: i.vat === null ? 1 : 0, covers: i.covers,
  }));
  // The company's own invoice of the month says it best, and counting both would count the VAT twice.
  const covered = new Set(input.invoices.map((i) => i.covers));
  const fees = (input.fees ?? []).filter((f) => !covered.has(f.company)).map(({ company, ...f }): VatPaidItem => ({
    source: company === 'BOSTA' ? 'COURIER' : 'PAYMENT_COMPANY', id: company, name: FEE_COMPANIES[company], group: null, usuallyNoVat: false, canSay: company === 'BOSTA', covers: null, ...f,
  }));
  // No spend, no bill.
  const ads = (input.ads ?? []).filter((a) => !covered.has(a.company) && (a.spend > 0 || !a.complete)).map(({ company, date, spend, complete, vatPercent }): VatPaidItem => {
    const missing = vatPercent === null ? 'NOT_SAID' : vatPercent > 0 && !complete ? 'FEE_NOT_KNOWN' : null;
    return {
      source: 'AD_PLATFORM', id: company, name: AD_COMPANIES[company], group: null, usuallyNoVat: false, date, bills: 1, amount: complete || spend > 0 ? Math.round(spend * unit) / unit : null, vatPercent, vatOnTop: true,
      vat: vatPercent === null ? null : vatOfBill(spend, vatPercent, true, unit), missing, canSay: true, unknownBills: missing === null ? 0 : 1, covers: null,
    };
  });
  return [...byBill.values(), ...purchases, ...fees, ...ads, ...invoices];
}

export interface VatPaidTotal {
  /** Null while something does not say its VAT, or nothing is recorded; `knownAmount` is then "at least". */
  amount: number | null;
  knownAmount: number;
  missing: Array<VatMissing | 'NOTHING_RECORDED'>;
  notSaid: number;
}

export function vatPaidTotal(items: readonly VatPaidItem[], unit: number): VatPaidTotal {
  const knownAmount = items.reduce((sum, item) => sum + Math.round((item.vat ?? 0) * unit), 0) / unit;
  const missing: VatPaidTotal['missing'] = (['NOT_SAID', 'FEE_NOT_KNOWN', 'NO_EXCHANGE_RATE'] as const).filter((reason) => items.some((item) => item.missing === reason));
  if (items.length === 0) missing.push('NOTHING_RECORDED');
  return { amount: missing.length === 0 ? knownAmount : null, knownAmount, missing, notSaid: items.filter((item) => item.missing === 'NOT_SAID').length };
}

/** Collected less paid. Unknown when either is. Below 0: more was paid than collected. */
export const vatDifference = (collected: Pick<VatCollected, 'amount'>, paid: Pick<VatPaidTotal, 'amount'>, unit: number) =>
  collected.amount === null || paid.amount === null ? null : (Math.round(collected.amount * unit) - Math.round(paid.amount * unit)) / unit;
