import type { Prisma } from '../../generated/prisma/client.js';
import { orderDiscountNetEnabled } from '../feature-flags/index.js';
import { lineNetTotal } from '../shopify/index.js';

type StoredLine = Pick<Prisma.OrderLineItemGetPayload<object>, 'originalTotal' | 'discountedTotal' | 'totalDiscount' | 'discountAllocations'>;

/**
 * Orders with `netTotal` on every line: after all discounts with the store's switch on, Shopify's line total with it off
 * (docs/ORDER_DISCOUNTS.md). `discountNet` says which rule the order was read with, so everything built from it can say so too.
 */
export function withNetTotals<T extends { currencyCode: string; lineItems: StoredLine[] }>(order: T, discountNet: boolean) {
  const { lineItems, ...rest } = order;
  return {
    ...(rest as Omit<T, 'lineItems'>),
    discountNet,
    lineItems: lineItems.map((line: T['lineItems'][number]) => ({
      ...line,
      discountNet,
      netTotal: discountNet ? lineNetTotal(line, order.currencyCode) : line.discountedTotal,
    })),
  };
}

/** Reads the switch beside the orders. A caller that reads several pages passes the value it started with, so one answer never uses both rules. */
export async function readWithNetTotals<T extends { currencyCode: string; lineItems: StoredLine[] }>(storeId: string, read: PromiseLike<T[]>, known?: boolean) {
  const [discountNet, orders] = await Promise.all([known ?? orderDiscountNetEnabled(storeId), read]);
  return orders.map((order) => withNetTotals(order, discountNet));
}
