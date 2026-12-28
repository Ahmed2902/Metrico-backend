/**
 * Product-level net revenue and COGS reversals per order (AHM-183). Pure: no database, no clock.
 *
 * Rules, by id:
 *  - REV-07: product revenue is the line after discounts, without customer-paid shipping, at Shopify's prices: with VAT when
 *    the store's prices include it. `tax` is then Unknown here (not zero).
 *    A store that counts sales without tax (docs/SALES_WITHOUT_TAX.md) gets the line's value, refunds and tax ready from
 *    that rule in `worth`; its tax is then known.
 *    The line after discounts comes from the one shared rule (docs/ORDER_DISCOUNTS.md); this module never works it out.
 *  - REV-08: a return adjusts product revenue only by exact, confirmed quantities and values (a refund line with a
 *    quantity and a subtotal). A refund line with no subtotal leaves the line's net revenue Unknown.
 *  - REV-09: a refund with money but no refund lines cannot be attributed to a product. It stays Unknown at product level
 *    and is listed as an unallocated refund, never spread. The order's own sales are lower by it (`orderRefund`).
 *  - REV-11: refund transactions are evidence only; this module never reads them, so a value is not deducted twice.
 *  - REV-12/13: an exchange's replacement value comes only from a Shopify transaction. Without one it is flagged and the
 *    revenue stays Unknown, never invented. The replacement's COGS counts, and it adds no revenue of its own, so there
 *    is no double revenue.
 *  - REV-14: COGS reverses only for returned units Shopify confirms restocked, or for units cancelled before fulfilment.
 *  - REV-15: a missing unit cost is Unknown, never zero.
 *  - COM-11: the sold quantity is the original `quantity`; refund rows are counted once. `currentQuantity` is only
 *    cross-checked, never subtracted again.
 * Courier returns (project 08) feed this through `courierReturns`, the same reversal path as a Shopify restock.
 */

import { Prisma } from '../../generated/prisma/client.js';
import { lineRefund, type LineWorth } from '../shopify/index.js';

export interface RefundLineInput {
  refundId: string;
  quantity: number;
  /** Exact refunded value of the line, as Shopify's prices are. Null when Shopify did not give it. */
  subtotal: number | null;
  tax: number | null;
  restocked: boolean;
  restockType: string | null;
}

export interface LineInput {
  lineId: string;
  productId: string | null;
  variantId: string | null;
  title: string;
  sku: string | null;
  /** Units sold originally. */
  quantity: number;
  /** Shopify's current quantity (after removals and refunds); a cross-check only. */
  currentQuantity: number;
  originalTotal: number | null;
  /** The line after discounts, as the repository read it (docs/ORDER_DISCOUNTS.md). Null when it cannot be read. */
  netTotal: number | null;
  /** The whole answer of the line rule, for a store that counts sales without tax. It then decides the line's revenue. */
  worth?: LineWorth;
  unitCost: number | null;
  costSource: string | null;
  costVersionId: string | null;
  refunds: RefundLineInput[];
}

/** A returned unit a courier confirmed (project 08). Feeds the same COGS reversal as a Shopify restock. */
export interface CourierReturnInput {
  lineId: string;
  quantity: number;
  /** True only when the unit is confirmed back in stock. */
  restocked: boolean;
}

export interface ExchangeInput {
  returnedLineId: string | null;
  replacementVariantId: string | null;
  title: string | null;
  quantity: number;
  unitCost: number | null;
  replacementValue: number | null;
  valueSource: 'SHOPIFY_TRANSACTION' | null;
}

export interface OrderEconomicsInput {
  orderId: string;
  currency: string;
  cancelledAt: Date | null;
  fulfillmentStatus: string | null;
  /** The store's `order-discount-net` switch: refunds follow the shared line rule. Absent or false keeps the earlier subtraction. */
  discountNet?: boolean;
  /** The store counts sales without the tax inside prices: revenue comes from each line's `worth`. */
  withoutTax?: boolean;
  lines: LineInput[];
  /** Refunds that carry money but no refund line rows. */
  refundsWithoutLines: Array<{ refundId: string; amount: number | null }>;
  /** What those refunds take off the order's sales: `orderRefund`. Null when it cannot be read. */
  refundedOnOrder?: number | null;
  exchanges?: ExchangeInput[];
  courierReturns?: CourierReturnInput[];
}

/** The revenue of a line without its tax: the customer's amounts beside the net, exact to the cent. */
function revenueWithoutTax(worth: LineWorth, gross: number | null, cancelled: boolean): LineEconomics['revenue'] {
  const paid = worth.paid?.toNumber() ?? null;
  const line = { basis: 'DISCOUNTED_TOTAL_WITHOUT_TAX' as const, gross, discounts: gross !== null && paid !== null ? round(gross - paid) : null, afterDiscounts: paid };
  if (cancelled) return { ...line, status: 'KNOWN', refunded: null, net: 0, tax: null, reason: 'ORDER_CANCELLED' };
  if (worth.paid === null || worth.net === null || worth.refunded === null || worth.taxInPrice === null)
    return { ...line, status: 'UNKNOWN', refunded: null, net: null, tax: null, reason: worth.reason ?? 'UNREADABLE_LINES' };
  const net = worth.net.minus(worth.refunded);
  return { ...line, status: 'KNOWN', refunded: worth.paid.minus(worth.taxInPrice).minus(net).toNumber(), net: net.toNumber(), tax: worth.taxInPrice.toNumber() };
}

const RESTOCK_TYPES_THAT_RESTOCK = new Set(['RETURN', 'CANCEL', 'LEGACY_RESTOCK']);
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export interface LineEconomics {
  lineId: string;
  productId: string | null;
  variantId: string | null;
  title: string;
  sku: string | null;
  units: { sold: number; refunded: number; restocked: number; cancelledBeforeFulfilment: number; courierReturned: number; net: number };
  revenue: {
    status: 'KNOWN' | 'UNKNOWN';
    basis: 'DISCOUNTED_TOTAL_EX_TAX' | 'DISCOUNTED_TOTAL_WITHOUT_TAX';
    gross: number | null;
    discounts: number | null;
    afterDiscounts: number | null;
    refunded: number | null;
    net: number | null;
    /**
     * The tax taken out of `net`: what is inside the prices, less what refunds gave back. `gross`, `afterDiscounts` and `refunded`
     * stay as the customer paid them, so afterDiscounts - refunded - tax = net. Null (not zero) unless the store counts sales
     * without tax (REV-07).
     */
    tax: number | null;
    reason?: 'NO_LINE_TOTAL' | 'REFUND_VALUE_UNKNOWN' | 'ORDER_CANCELLED' | 'UNREADABLE_LINES' | 'TAX_NOT_READ';
  };
  cogs: {
    status: 'KNOWN' | 'UNKNOWN';
    unitCost: number | null;
    sold: number | null;
    reversed: number | null;
    net: number | null;
    reversedUnits: number;
    source: string | null;
    versionId: string | null;
    reason?: 'NO_COST';
  };
  flags: string[];
  rules: string[];
}

export interface ExchangeEconomics {
  returnedLineId: string | null;
  replacementVariantId: string | null;
  title: string | null;
  quantity: number;
  revenue: { status: 'KNOWN' | 'UNKNOWN'; amount: number | null; source: 'SHOPIFY_TRANSACTION' | null };
  cogs: { status: 'KNOWN' | 'UNKNOWN'; amount: number | null };
  flags: string[];
  rules: string[];
}

export function resolveLineEconomics(order: OrderEconomicsInput): {
  orderId: string;
  currency: string;
  lines: LineEconomics[];
  exchanges: ExchangeEconomics[];
  unallocatedRefunds: Array<{ refundId: string; amount: number | null }>;
  /** Money given back without naming a product, without its shipping. It lowers the order's sales and no product's. Null: not known. */
  refundedOnOrder: number | null;
  totals: {
    revenue: { status: 'KNOWN' | 'INCOMPLETE'; net: number | null; knownSubtotal: number; unknownLines: number };
    cogs: { status: 'KNOWN' | 'INCOMPLETE'; net: number | null; knownSubtotal: number; unknownLines: number };
  };
  flags: string[];
} {
  const cancelledBeforeFulfilment = order.cancelledAt !== null && (order.fulfillmentStatus ?? 'UNFULFILLED') === 'UNFULFILLED';
  const orderFlags: string[] = [];
  if (order.cancelledAt) orderFlags.push('ORDER_CANCELLED');
  const courierByLine = new Map<string, number>();
  for (const r of order.courierReturns ?? []) if (r.restocked) courierByLine.set(r.lineId, (courierByLine.get(r.lineId) ?? 0) + r.quantity);

  const lines: LineEconomics[] = order.lines.map((line) => {
    const flags: string[] = [];
    const refundedUnits = line.refunds.reduce((s, r) => s + r.quantity, 0);
    const restockedUnits = line.refunds.filter((r) => r.restocked && (r.restockType === null || RESTOCK_TYPES_THAT_RESTOCK.has(r.restockType))).reduce((s, r) => s + r.quantity, 0);
    const courierReturned = courierByLine.get(line.lineId) ?? 0;
    if (refundedUnits > line.quantity) flags.push('REFUND_EXCEEDS_SOLD');
    if (line.quantity - refundedUnits !== line.currentQuantity && !order.cancelledAt) flags.push('CURRENT_QUANTITY_MISMATCH');

    // Units cancelled before fulfilment reverse in full: whatever has not already reversed through a restock.
    const alreadyReversed = Math.min(line.quantity, restockedUnits + courierReturned);
    const cancelledUnits = cancelledBeforeFulfilment ? Math.max(0, line.quantity - alreadyReversed) : 0;
    const reversedUnits = Math.min(line.quantity, alreadyReversed + cancelledUnits);

    // Revenue.
    let revenue: LineEconomics['revenue'];
    const gross = line.originalTotal;
    const after = line.netTotal;
    const discounts = gross !== null && after !== null ? round(gross - after) : null;
    const refundValueUnknown = line.refunds.some((r) => r.subtotal === null);
    if (order.withoutTax && line.worth) {
      revenue = revenueWithoutTax(line.worth, gross, order.cancelledAt !== null);
    } else if (order.cancelledAt) {
      revenue = { status: 'KNOWN', basis: 'DISCOUNTED_TOTAL_EX_TAX', gross, discounts, afterDiscounts: after, refunded: null, net: 0, tax: null, reason: 'ORDER_CANCELLED' };
    } else if (after === null) {
      revenue = { status: 'UNKNOWN', basis: 'DISCOUNTED_TOTAL_EX_TAX', gross, discounts, afterDiscounts: null, refunded: null, net: null, tax: null, reason: order.discountNet ? 'UNREADABLE_LINES' : 'NO_LINE_TOTAL' };
    } else if (refundValueUnknown) {
      revenue = { status: 'UNKNOWN', basis: 'DISCOUNTED_TOTAL_EX_TAX', gross, discounts, afterDiscounts: after, refunded: null, net: null, tax: null, reason: 'REFUND_VALUE_UNKNOWN' };
    } else {
      const refunded = order.discountNet
        ? (lineRefund({ net: new Prisma.Decimal(after), quantity: line.quantity, refunds: line.refunds })?.toNumber() ?? null)
        : round(line.refunds.reduce((s, r) => s + (r.subtotal ?? 0), 0));
      if (refunded === null) revenue = { status: 'UNKNOWN', basis: 'DISCOUNTED_TOTAL_EX_TAX', gross, discounts, afterDiscounts: after, refunded: null, net: null, tax: null, reason: 'UNREADABLE_LINES' };
      else revenue = { status: 'KNOWN', basis: 'DISCOUNTED_TOTAL_EX_TAX', gross, discounts, afterDiscounts: after, refunded, net: round(after - refunded), tax: null };
    }

    // COGS.
    let cogs: LineEconomics['cogs'];
    if (line.unitCost === null) {
      cogs = { status: 'UNKNOWN', unitCost: null, sold: null, reversed: null, net: null, reversedUnits, source: line.costSource, versionId: line.costVersionId, reason: 'NO_COST' };
    } else {
      const sold = round(line.unitCost * line.quantity);
      const reversed = round(line.unitCost * reversedUnits);
      cogs = { status: 'KNOWN', unitCost: line.unitCost, sold, reversed, net: round(sold - reversed), reversedUnits, source: line.costSource, versionId: line.costVersionId };
    }
    const unitsNet = line.quantity - reversedUnits;
    return {
      lineId: line.lineId,
      productId: line.productId,
      variantId: line.variantId,
      title: line.title,
      sku: line.sku,
      units: { sold: line.quantity, refunded: refundedUnits, restocked: restockedUnits, cancelledBeforeFulfilment: cancelledUnits, courierReturned, net: unitsNet },
      revenue,
      cogs,
      flags,
      rules: ['REV-07', 'REV-08', 'REV-14', 'COM-11'],
    };
  });

  // Exchanges.
  const exchanges: ExchangeEconomics[] = (order.exchanges ?? []).map((x) => {
    const flags: string[] = [];
    const valueOk = x.replacementValue !== null && x.valueSource === 'SHOPIFY_TRANSACTION';
    if (!valueOk) flags.push('REPLACEMENT_VALUE_MISSING');
    if (x.unitCost === null) flags.push('REPLACEMENT_COST_UNKNOWN');
    return {
      returnedLineId: x.returnedLineId,
      replacementVariantId: x.replacementVariantId,
      title: x.title,
      quantity: x.quantity,
      revenue: valueOk ? { status: 'KNOWN', amount: round(x.replacementValue!), source: 'SHOPIFY_TRANSACTION' } : { status: 'UNKNOWN', amount: null, source: null },
      cogs: x.unitCost === null ? { status: 'UNKNOWN', amount: null } : { status: 'KNOWN', amount: round(x.unitCost * x.quantity) },
      flags,
      rules: ['REV-12', 'REV-13'],
    };
  });

  // REV-09: refunds with money and no refund lines cannot be placed on a product.
  const unallocatedRefunds = order.refundsWithoutLines.filter((r) => r.amount === null || r.amount !== 0);
  if (unallocatedRefunds.length > 0) orderFlags.push('UNALLOCATED_REFUND');

  const refundedOnOrder = order.cancelledAt || unallocatedRefunds.length === 0 ? 0 : (order.refundedOnOrder ?? null);

  const revKnown = [...lines.map((l) => l.revenue), ...exchanges.map((x) => ({ status: x.revenue.status, net: x.revenue.amount }))];
  const revUnknownLines = revKnown.filter((r) => r.status === 'UNKNOWN').length + (refundedOnOrder === null ? unallocatedRefunds.length : 0);
  const revSubtotal = round(revKnown.reduce((s, r) => s + (r.status === 'KNOWN' ? ((r as { net: number | null }).net ?? 0) : 0), 0) - (refundedOnOrder ?? 0));
  const cogsParts = [...lines.map((l) => l.cogs), ...exchanges.map((x) => ({ status: x.cogs.status, net: x.cogs.amount }))];
  const cogsUnknown = cogsParts.filter((c) => c.status === 'UNKNOWN').length;
  const cogsSubtotal = round(cogsParts.reduce((s, c) => s + (c.status === 'KNOWN' ? ((c as { net: number | null }).net ?? 0) : 0), 0));

  return {
    orderId: order.orderId,
    currency: order.currency,
    lines,
    exchanges,
    unallocatedRefunds,
    refundedOnOrder,
    totals: {
      revenue: { status: revUnknownLines === 0 ? 'KNOWN' : 'INCOMPLETE', net: revUnknownLines === 0 ? revSubtotal : null, knownSubtotal: revSubtotal, unknownLines: revUnknownLines },
      cogs: { status: cogsUnknown === 0 ? 'KNOWN' : 'INCOMPLETE', net: cogsUnknown === 0 ? cogsSubtotal : null, knownSubtotal: cogsSubtotal, unknownLines: cogsUnknown },
    },
    flags: orderFlags,
  };
}
