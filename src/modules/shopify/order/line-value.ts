/**
 * What an order line is worth after all discounts and refunds. The contract is docs/ORDER_DISCOUNTS.md.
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
 * UNPROVEN ASSUMPTION, held only here (and in `lineRefundRule` of line-value.sql.ts): a refund line's `subtotal` already has
 * the order-level discount taken off. Shopify only says "the subtotal price of a refunded line item". No store may be
 * switched on before a real discounted and partly refunded order proves it.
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

export interface LineSalesRow extends Omit<LineValueInput, 'originalTotal' | 'totalDiscount' | 'discountAllocations'> {
  /** The store's `order-discount-net` switch, read once by the repository that loaded the row. Absent means off. */
  discountNet?: boolean;
  originalTotal?: Amount;
  totalDiscount?: Amount;
  discountAllocations?: unknown;
  quantity: number;
  currentQuantity: number;
  order: { currencyCode: string };
  refundLines: readonly LineRefundInput[];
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
export function lineSales(row: LineSalesRow): { units: number; productRevenue: number | null; refunds: number | null } {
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

  const net = lineNetTotal(
    { originalTotal: row.originalTotal, discountedTotal: row.discountedTotal, totalDiscount: row.totalDiscount, discountAllocations: row.discountAllocations },
    row.order.currencyCode,
  );
  const refunded = lineRefund({ net, quantity: row.quantity, refunds: row.refundLines });
  if (net === null || refunded === null) return { units: adjusted.units, productRevenue: null, refunds: null };
  const removedUnits = Math.max(0, row.quantity - row.currentQuantity - refundedUnits);
  const removed = row.quantity > 0 ? net.times(removedUnits).div(row.quantity) : new Prisma.Decimal(0);
  const left = Prisma.Decimal.max(0, net.minus(refunded));
  return { units: adjusted.units, productRevenue: net.toNumber(), refunds: refunded.plus(Prisma.Decimal.min(removed, left)).toNumber() };
}
