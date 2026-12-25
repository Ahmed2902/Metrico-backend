/**
 * What an order line is worth after all discounts and refunds, and without the tax inside its price. The contracts are
 * docs/ORDER_DISCOUNTS.md and docs/SALES_WITHOUT_TAX.md.
 *
 * This file is the only TypeScript implementation; `line-value.sql.ts` is the only SQL one. The two are held together by the
 * shared cases in tests/modules/shopify/order/line-value.cases.ts. Unknown is null, never 0 and never the earlier value.
 */
import { Prisma } from '../../../generated/prisma/client.js';
import { lineAdjustment } from './order-adjustments.js';

type Decimal = Prisma.Decimal;
type Amount = { toString(): string } | null | undefined;

/** The largest difference that counts as rounding, for each refund row of a line. */
export const REFUND_ROUNDING_PER_ROW = '0.01';

/** Currencies whose smallest unit is not a hundredth. The SQL side reads the same two lists. */
export const WHOLE_UNIT_CURRENCIES = ['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];
export const THOUSANDTH_CURRENCIES = ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'];
const smallestUnit = (currencyCode: string) => new Prisma.Decimal(WHOLE_UNIT_CURRENCIES.includes(currencyCode) ? '1' : THOUSANDTH_CURRENCIES.includes(currencyCode) ? '0.001' : '0.01');

/** Shopify sends money as a plain decimal string. Anything else (a sign, an exponent, text, a JSON number) is not read. */
const PLAIN_AMOUNT = /^[0-9]{1,14}([.][0-9]{1,6})?$/;

const decimal = (value: Amount): Decimal | null => (value === null || value === undefined ? null : new Prisma.Decimal(value.toString()));
const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;

export interface LineValueInput {
  originalTotal: Amount;
  /** Shopify's line totals without order-level discounts. Only read to see that an empty list contradicts them. */
  discountedTotal: Amount;
  totalDiscount: Amount;
  /** The stored `discountAllocations` JSON, as it is. */
  discountAllocations: unknown;
}

/** The line after every line and order discount, before refunds: `originalTotal` minus the allocations, in shop money. */
export function lineNetTotal(line: LineValueInput, currencyCode: string): Decimal | null {
  const original = decimal(line.originalTotal);
  if (original === null || original.isNegative() || !Array.isArray(line.discountAllocations)) return null;
  const allocations = line.discountAllocations as unknown[];
  if (allocations.length === 0) {
    const discount = decimal(line.totalDiscount);
    const discounted = decimal(line.discountedTotal);
    if ((discount !== null && discount.gt(0)) || (discounted !== null && discounted.lt(original))) return null;
    return original;
  }
  let allocated = new Prisma.Decimal(0);
  for (const allocation of allocations) {
    const money = field(field(allocation, 'allocatedAmountSet'), 'shopMoney');
    const amount = field(money, 'amount');
    if (field(money, 'currencyCode') !== currencyCode || typeof amount !== 'string' || !PLAIN_AMOUNT.test(amount)) return null;
    allocated = allocated.plus(amount);
  }
  return allocated.gt(original) ? null : original.minus(allocated);
}

export interface LineRefundInput {
  quantity: number;
  subtotal: Amount;
}

/**
 * How much of a line's net value its refunds took back.
 *
 * ASSUMPTION, held only here (and in `lineRefundRule` of line-value.sql.ts): a refund line's `subtotal` already has the
 * order-level discount taken off. Shopify only says "the subtotal price of a refunded line item". Seen on 25 December 2026 in
 * Shopify's calculation for a refund (`suggestedRefund`), not on a stored refund. A partial refund has no check per line.
 *
 * That is why a refund above the net value is Unknown and not capped: it is the very case that would prove the assumption wrong.
 */
export function lineRefund(input: { net: Decimal | null; quantity: number; refunds: readonly LineRefundInput[] }): Decimal | null {
  if (input.net === null) return null;
  let refunded = new Prisma.Decimal(0);
  let units = 0;
  for (const refund of input.refunds) {
    const subtotal = decimal(refund.subtotal);
    if (subtotal === null) return null;
    refunded = refunded.plus(subtotal);
    units += refund.quantity;
  }
  if (input.refunds.length === 0) return refunded;
  const rounding = new Prisma.Decimal(REFUND_ROUNDING_PER_ROW).times(input.refunds.length);
  if (units >= input.quantity && refunded.minus(input.net).abs().lte(rounding)) return input.net;
  return refunded.gt(input.net.plus(rounding)) ? null : refunded;
}

/** The fields of an order that say whether its prices hold tax. */
export interface OrderTaxInput {
  currencyCode: string;
  taxesIncluded?: boolean | null;
  /** Shopify's tax of the order as it is now, after returns. */
  currentTotalTaxAmount?: Amount;
  _count?: { refunds: number };
}

export interface TaxedLineInput extends LineValueInput {
  quantity: number;
  currentQuantity: number;
  /** The stored `taxLines` JSON, as it is. */
  taxLines?: unknown;
  /** Shopify's own value of the units that are left, after all discounts and without tax. Null when not read. */
  priceAfterDiscountsBeforeTax?: Amount;
  refundLines: ReadonlyArray<LineRefundInput & { tax?: Amount }>;
  order: OrderTaxInput;
}

export type LineUnknown = 'TAX_NOT_READ' | 'UNREADABLE_LINES';

/** A line with the store's rule in force. `net` and `refunded` are what sales are made of, `paid` is what the customer saw. */
export interface LineWorth {
  /** After all discounts, as the customer paid it. */
  paid: Decimal | null;
  /** `paid` without the tax that is inside it. Equal to `paid` while the store counts sales with tax. */
  net: Decimal | null;
  /** What refunds took back of `net`. */
  refunded: Decimal | null;
  /** The tax that is still inside the prices of the line: of `paid`, less what went back. 0 while the store counts sales with tax. */
  taxInPrice: Decimal | null;
  reason: LineUnknown | null;
}

const ZERO = new Prisma.Decimal(0);
const cents = (count: number) => new Prisma.Decimal(REFUND_ROUNDING_PER_ROW).times(count);

/** The tax of a line, "after discounts and before returns" (Shopify). Null when one amount cannot be read. An empty list is a known 0. */
function lineTax(taxLines: unknown, currencyCode: string): Decimal | null {
  if (!Array.isArray(taxLines)) return null;
  let tax = ZERO;
  for (const taxLine of taxLines as unknown[]) {
    const money = field(field(taxLine, 'priceSet'), 'shopMoney');
    const amount = field(money, 'amount');
    if (field(money, 'currencyCode') !== currencyCode || typeof amount !== 'string' || !PLAIN_AMOUNT.test(amount)) return null;
    tax = tax.plus(amount);
  }
  return tax;
}

/** An order that carries no tax at all: it has none now and nothing was refunded, so none can have gone back. */
const hasNoTax = (order: Omit<OrderTaxInput, 'currencyCode'>) =>
  (order.taxesIncluded === null || order.taxesIncluded === undefined) && decimal(order.currentTotalTaxAmount)?.isZero() === true && order._count?.refunds === 0;

/**
 * The tax inside the line's price. 0 when tax comes on top of prices.
 *
 * An order read before Metrico stored tax does not say which of the two it is. It is known only when that makes no difference:
 * the order has no tax now, nothing was refunded on it, and the line still has all its units. Then its lines never had tax.
 */
function taxInside(line: TaxedLineInput): Decimal | null {
  const { order } = line;
  if (order.taxesIncluded === true) return lineTax(line.taxLines, order.currencyCode);
  if (order.taxesIncluded === false) return ZERO;
  return hasNoTax(order) && line.refundLines.length === 0 && line.currentQuantity === line.quantity ? ZERO : null;
}

/**
 * Whether Shopify's own figures contradict ours.
 *  1. More tax went back than the line had.
 *  2. The refund is at least as close to the units' share without tax as to their share with it, although it reports tax: then
 *     `subtotal` does not hold the tax. This is the UNPROVEN ASSUMPTION of the tax rule, and this is what proves it wrong on a
 *     real line. No tolerance, so no rounding of a currency or of a split discount hides it. Where the tax of those units is
 *     within two smallest units of the currency per refund row, the two shares cannot be told apart and only rounding is at stake.
 *  3. The units that are left are worth something else than Shopify says. Skipped where the two do not speak of the same units:
 *     Shopify counts more units left than were sold less refunded.
 * Shopify works out a refund line's value itself; an amount typed by hand goes to the money transaction, not to the line.
 */
function contradicted(line: TaxedLineInput, net: Decimal, tax: Decimal, refunds: { rows: number; units: number; subtotal: Decimal; tax: Decimal }): boolean {
  const { quantity, currentQuantity } = line;
  const rounding = cents(refunds.rows + 1);
  if (refunds.tax.gt(tax.plus(rounding))) return true;
  const noise = smallestUnit(line.order.currencyCode).times(2 * refunds.rows);
  if (refunds.units > 0 && refunds.units <= quantity && refunds.tax.gt(noise) && tax.times(refunds.units).gt(noise.times(quantity))) {
    // Both sides are times the quantity, so nothing is divided.
    const value = refunds.subtotal.times(quantity);
    if (value.minus(net.times(refunds.units)).abs().lte(value.minus(net.plus(tax).times(refunds.units)).abs())) return true;
  }
  const shopify = decimal(line.priceAfterDiscountsBeforeTax);
  if (shopify === null || quantity <= 0 || currentQuantity > quantity - refunds.units) return false;
  const removed = currentQuantity < quantity - refunds.units ? 1 : 0;
  return net.times(currentQuantity).div(quantity).minus(shopify).abs().gt(cents(refunds.rows + 1 + removed));
}

/** One line under the rule. The SQL side is `lineNetWithoutTaxSql` and `lineRefundSql`; the shared cases hold the two together. */
export function lineWorth(line: TaxedLineInput, withoutTax: boolean): LineWorth {
  const paid = lineNetTotal(line, line.order.currencyCode);
  const tax = withoutTax ? taxInside(line) : ZERO;
  if (paid === null) return { paid, net: null, refunded: null, taxInPrice: null, reason: tax === null ? 'TAX_NOT_READ' : 'UNREADABLE_LINES' };
  if (!withoutTax) {
    const refunded = lineRefund({ net: paid, quantity: line.quantity, refunds: line.refundLines });
    return { paid, net: paid, refunded, taxInPrice: ZERO, reason: refunded === null ? 'UNREADABLE_LINES' : null };
  }

  const unread: LineWorth = { paid, net: null, refunded: null, taxInPrice: null, reason: 'TAX_NOT_READ' };
  if (tax === null || tax.gt(paid)) return unread;
  const net = paid.minus(tax);

  const total = { rows: line.refundLines.length, units: 0, subtotal: ZERO, tax: ZERO };
  let missingTax = false;
  let missingValue = false;
  const refunds = line.refundLines.map((refund) => {
    const subtotal = decimal(refund.subtotal);
    const inside = line.order.taxesIncluded === true ? decimal(refund.tax) : ZERO;
    missingValue ||= subtotal === null;
    missingTax ||= inside === null || inside.isNegative() || (subtotal !== null && inside.gt(subtotal));
    total.units += refund.quantity;
    total.subtotal = total.subtotal.plus(subtotal ?? 0);
    total.tax = total.tax.plus(inside ?? 0);
    return { quantity: refund.quantity, subtotal: subtotal === null || inside === null ? null : subtotal.minus(inside) };
  });
  if (missingTax) return { ...unread, net };
  if (missingValue) return { paid, net, refunded: null, taxInPrice: null, reason: 'UNREADABLE_LINES' };
  if (contradicted(line, net, tax, total)) return unread;
  const refunded = lineRefund({ net, quantity: line.quantity, refunds });
  if (refunded === null) return { paid, net, refunded: null, taxInPrice: null, reason: 'UNREADABLE_LINES' };
  // Everything went back, to the cent: so did the tax.
  return { paid, net, refunded, taxInPrice: total.rows > 0 && refunded.equals(net) && total.units >= line.quantity ? ZERO : tax.minus(total.tax), reason: null };
}

/** What the customer paid for shipping, without the tax that is inside it. Null when that tax is not read. */
export function shippingWithoutTax(order: Omit<OrderTaxInput, 'currencyCode'> & { currentShippingAmount: Amount; currentShippingTaxAmount?: Amount }): Decimal | null {
  const shipping = decimal(order.currentShippingAmount);
  // Free shipping has no tax, whatever is known about the order.
  if (shipping === null || shipping.isZero() || order.taxesIncluded === false || hasNoTax(order)) return shipping;
  const tax = order.taxesIncluded === true ? decimal(order.currentShippingTaxAmount) : null;
  return tax === null || tax.isNegative() || tax.gt(shipping) ? null : shipping.minus(tax);
}

/** What a reader must select beside its own fields to value a line without tax. Nothing extra while the switch is off. */
export const lineTaxSelect = (rule: { withoutTax: boolean }) => ({ taxLines: rule.withoutTax, priceAfterDiscountsBeforeTax: rule.withoutTax });
export const orderTaxSelect = (rule: { withoutTax: boolean }) => ({
  taxesIncluded: rule.withoutTax,
  currentTotalTaxAmount: rule.withoutTax,
  _count: rule.withoutTax ? { select: { refunds: true as const } } : false,
});

export interface LineSalesRow extends Omit<LineValueInput, 'originalTotal' | 'totalDiscount' | 'discountAllocations'>, Pick<TaxedLineInput, 'taxLines' | 'priceAfterDiscountsBeforeTax'> {
  /** The store's line rule, read once by the repository that loaded the row. Absent means off. */
  discountNet?: boolean;
  withoutTax?: boolean;
  originalTotal?: Amount;
  totalDiscount?: Amount;
  discountAllocations?: unknown;
  quantity: number;
  currentQuantity: number;
  order: OrderTaxInput;
  refundLines: TaxedLineInput['refundLines'];
}

const number = (value: Amount) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * One line as the product screens read it: units taken back, the line after discounts, and what came off it again. The two
 * amounts are null together, so a line is either read in full or counted as unreadable.
 *
 * Units removed from an order without a refund leave these screens and stay in Money; that difference is older than this rule
 * and is kept (docs/ORDER_DISCOUNTS.md, "Not changed").
 */
export function lineSales(row: LineSalesRow): { units: number; productRevenue: number | null; refunds: number | null; reason?: LineUnknown } {
  const refundedUnits = row.refundLines.reduce((sum, refund) => sum + refund.quantity, 0);
  const before = number(row.discountedTotal);
  const adjusted = lineAdjustment({
    quantity: row.quantity,
    currentQuantity: row.currentQuantity,
    productRevenue: before,
    refundedUnits,
    refundedValue: row.refundLines.reduce((sum, refund) => sum + number(refund.subtotal), 0),
  });
  if (!row.discountNet) return { units: adjusted.units, productRevenue: before, refunds: adjusted.value };

  const { net, refunded, reason } = lineWorth(
    { ...row, originalTotal: row.originalTotal, totalDiscount: row.totalDiscount, discountAllocations: row.discountAllocations },
    row.withoutTax === true,
  );
  if (net === null || refunded === null) return { units: adjusted.units, productRevenue: null, refunds: null, reason: reason ?? 'UNREADABLE_LINES' };
  const removedUnits = Math.max(0, row.quantity - row.currentQuantity - refundedUnits);
  const removed = row.quantity > 0 ? net.times(removedUnits).div(row.quantity) : new Prisma.Decimal(0);
  const left = Prisma.Decimal.max(0, net.minus(refunded));
  return { units: adjusted.units, productRevenue: net.toNumber(), refunds: refunded.plus(Prisma.Decimal.min(removed, left)).toNumber() };
}
