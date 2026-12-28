import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays, startOfStoreDate } from '../../lib/store-dates.js';

const DAY_MS = 86_400_000;
/** Ad advice reads costs over 90 days, and a return without an answer makes them incomplete. */
const OLDER_THAN_DAYS = 91;

/**
 * Returned orders for the page "Returns to check" (docs/DEMO_DATA_MODE.md). Shopify says of none of them that the item is back in stock.
 * Without a courier two wait for an answer. With a courier the store said that returned items count as back in stock, and three count so.
 * They are extra orders from three months ago, before the demo's history, so they leave its profit, margins and ad advice as they are.
 */
export async function seedDemoReturns(client: PrismaClient, input: {
  storeId: string; scenario: 'courier' | 'no-courier'; currencyCode: string; timeZone: string; today: string; id: (key: string) => string; gatewayKey: string;
  /** One whose cost is not known: its margin is Unknown with or without a return. */
  product: { productId: string; variantId: string; shopifyProductId: string; shopifyVariantId: string; title: string; price: number };
}) {
  const { storeId, currencyCode, id } = input;
  const { price, productId, variantId, shopifyProductId, shopifyVariantId, title } = input.product;
  const bySetting = input.scenario === 'courier';
  if (bySetting) await client.returnSetting.create({ data: { storeId, backInStockUnlessLost: true } });
  for (let n = 1; n <= (bySetting ? 3 : 2); n++) {
    const orderId = id(`order:returned:${n}`), lineId = id(`line:returned:${n}`);
    const at = new Date(startOfStoreDate(addDateDays(input.today, -(OLDER_THAN_DAYS + n)), input.timeZone).getTime() + 11 * 3_600_000);
    const refundedAt = new Date(at.getTime() + (6 + n) * DAY_MS);
    // As Shopify leaves an order after a full refund: nothing of it is left, and the refund says what was given back.
    await client.order.create({ data: {
      id: orderId, storeId, shopifyOrderId: `demo-order-returned-${n}`, name: `Demo #returned-${n}`, shopifyCreatedAt: at, processedAt: at, currencyCode, taxesIncluded: true,
      currentTotalAmount: 0, currentSubtotalAmount: 0, currentTotalDiscountsAmount: 0, currentShippingAmount: 0, currentTotalTaxAmount: 0, currentShippingTaxAmount: 0, currentSubtotalLineItemsQuantity: 0,
      displayFinancialStatus: 'REFUNDED', displayFulfillmentStatus: 'FULFILLED', customerOrderIndex: 1, sourceName: 'web', rawJson: { demo: true },
    } });
    await client.orderLineItem.create({ data: {
      id: lineId, orderId, productId, variantId, shopifyProductId, shopifyVariantId, title, shopifyLineItemId: `demo-line-returned-${n}`, quantity: 1, currentQuantity: 0,
      originalUnitPrice: price, originalTotal: price, discountedTotal: price, discountedUnitPriceAfterAllDiscounts: price, totalDiscount: 0, discountAllocations: [], taxLines: [],
    } });
    await client.orderPaymentGateway.create({ data: { storeId, orderId, gatewayKey: input.gatewayKey, gatewayName: 'Bank transfer', amount: price } });
    await client.refund.create({ data: {
      id: id(`refund:returned:${n}`), orderId, shopifyRefundId: `demo-refund-returned-${n}`, shopifyCreatedAt: refundedAt, processedAt: refundedAt, totalRefunded: price, currencyCode,
      lineItems: { create: { id: id(`refund-line:returned:${n}`), orderLineItemId: lineId, quantity: 1, restocked: false, restockType: 'NO_RESTOCK', price, subtotal: price, tax: 0 } },
    } });
    // Money given back later without an item, read before Metrico asked Shopify how much of it was shipping: sales of that day are Unknown.
    if (n === 1) {
      const later = new Date(refundedAt.getTime() + DAY_MS);
      await client.refund.create({ data: { id: id('refund:unread'), orderId, shopifyRefundId: 'demo-refund-unread', shopifyCreatedAt: later, processedAt: later, totalRefunded: Math.round(price * 10) / 100, currencyCode } });
    }
  }
}
