import type { Prisma } from '../../generated/prisma/client.js';
import { lineRuleOf, type LineRule } from '../feature-flags/index.js';
import { lineWorth, type LineWorth, type OrderTaxInput } from '../shopify/index.js';

type StoredLine = Pick<
  Prisma.OrderLineItemGetPayload<object>,
  'quantity' | 'currentQuantity' | 'originalTotal' | 'discountedTotal' | 'totalDiscount' | 'discountAllocations' | 'taxLines' | 'priceAfterDiscountsBeforeTax'
> & { refundLines: Array<{ quantity: number; subtotal: Prisma.Decimal | null; tax: Prisma.Decimal | null }> };
type StoredOrder = OrderTaxInput & { lineItems: StoredLine[] };

/**
 * Orders with `netTotal` on every line: after all discounts with the store's switch on, Shopify's line total with it off
 * (docs/ORDER_DISCOUNTS.md), and without the tax inside the price when the store counts sales without tax
 * (docs/SALES_WITHOUT_TAX.md). `worth` holds the whole answer of the rule. The two flags say which rule the order was read
 * with, so everything built from it can say so too.
 */
export function withNetTotals<T extends StoredOrder>(order: T, rule: LineRule) {
  const { lineItems, ...rest } = order;
  return {
    ...(rest as Omit<T, 'lineItems'>),
    ...rule,
    lineItems: lineItems.map((line: T['lineItems'][number]) => {
      const worth: LineWorth | null = rule.discountNet ? lineWorth({ ...line, order }, rule.withoutTax) : null;
      return { ...line, ...rule, worth, netTotal: worth ? worth.net : line.discountedTotal };
    }),
  };
}

/** Reads the switches beside the orders. A caller that reads several pages passes the rule it started with, so one answer never uses two. */
export async function readWithNetTotals<T extends StoredOrder>(storeId: string, read: PromiseLike<T[]>, known?: LineRule) {
  const [rule, orders] = await Promise.all([known ?? lineRuleOf(storeId), read]);
  return orders.map((order) => withNetTotals(order, rule));
}
