import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays, startOfStoreDate } from '../../lib/store-dates.js';
import type { DemoCourierOrder } from './demo.courier.js';

const round = (value: number) => Math.round(value * 100) / 100;

/** First sequence of these orders, apart from the ad-sold and organic ones, so adding them changes nothing about any of those. */
const SEQUENCE = 2_000_000;

/**
 * Products the demo adds to the catalogue, so the product advice has something to say (docs/DEMO_DATA_MODE.md): one is sold
 * below its cost, one is refunded far more often than the rest, two are often bought in one order, and one is sold out. No ad sells them, so no ad decision changes. The third state,
 * a product that stopped selling, is the catalogue's fifth product.
 */
export async function seedDemoProductStories(client: PrismaClient, input: {
  storeId: string; scenario: 'courier' | 'no-courier'; currencyCode: string; timeZone: string; today: string; now: Date; start: Date; id: (key: string) => string; averagePrice: number; locationId: string; collectionId: string;
  gateway: { key: string; name: string };
}) {
  const { storeId, currencyCode, id, now, start } = input;
  const orders: Prisma.OrderCreateManyInput[] = [];
  const lines: Prisma.OrderLineItemCreateManyInput[] = [];
  const gateways: Prisma.OrderPaymentGatewayCreateManyInput[] = [];
  const courierOrders: DemoCourierOrder[] = [];
  const refunds: Array<{ key: string; orderId: string; lineId: string; at: Date; price: number }> = [];
  const stories = [
    // Discounted so far that what is left is under its cost.
    { key: 'clearance', title: 'Demo · Clearance mug', price: round(input.averagePrice * 0.3), costShare: 1.2, units: 8, everyDays: 3, refunded: 0, stock: 60 },
    { key: 'misfit', title: 'Demo · Slim-fit shirt', price: round(input.averagePrice * 0.5), costShare: 0.4, units: 24, everyDays: 1, refunded: 8, stock: 90 },
    // 12 of the 20 orders with the lamp also have the bulbs. The bulbs never sell alone.
    { key: 'lamp', title: 'Demo · Desk lamp', price: round(input.averagePrice * 0.6), costShare: 0.45, units: 20, everyDays: 1, refunded: 0, stock: 60, partner: { key: 'bulbs', orders: 12 } },
    { key: 'bulbs', title: 'Demo · Spare bulbs', price: round(input.averagePrice * 0.1), costShare: 0.4, units: 0, everyDays: 1, refunded: 0, stock: 60 },
    // Sold every day until the last one went.
    { key: 'soldout', title: 'Demo · Travel bottle', price: round(input.averagePrice * 0.2), costShare: 0.4, units: 26, everyDays: 1, refunded: 0, stock: 0 },
  ];
  let sequence = SEQUENCE;
  for (const story of stories) {
    const productId = id(`story-product:${story.key}`), variantId = id(`story-variant:${story.key}`), itemId = id(`story-item:${story.key}`);
    const shopifyProductId = `demo-product-${story.key}`, shopifyVariantId = `demo-variant-${story.key}`;
    await client.product.create({ data: { id: productId, storeId, shopifyProductId, title: story.title, handle: `demo-${story.key}`, status: 'ACTIVE', tracksInventory: true, totalInventory: story.stock, publishedAt: start } });
    await client.productCollection.create({ data: { productId, collectionId: input.collectionId } });
    await client.productVariant.create({ data: { id: variantId, storeId, productId, shopifyVariantId, title: 'Default', sku: `DEMO-${story.key.toUpperCase()}`, price: story.price, availableForSale: true, inventoryPolicy: 'DENY', inventoryQuantity: story.stock } });
    await client.variantCost.create({ data: { variantId, amount: round(story.price * story.costShare), currency: currencyCode, source: 'MANUAL', effectiveFrom: start } });
    await client.inventoryItem.create({ data: { id: itemId, storeId, variantId, shopifyInventoryItemId: `demo-item-${story.key}`, tracked: true } });
    await client.inventoryLevelCurrent.create({ data: { inventoryItemId: itemId, locationId: input.locationId, available: story.stock, onHand: story.stock, lastReconciledAt: now } });

    for (let n = 0; n < story.units; n++) {
      const orderId = id(`order:${story.key}:${n}`), lineId = id(`line:${story.key}:${n}`), name = `Demo #${story.key}-${n}`;
      const at = new Date(startOfStoreDate(addDateDays(input.today, -(3 + n * story.everyDays)), input.timeZone).getTime() + 13 * 3_600_000);
      const refunded = n >= story.units - story.refunded;
      const partner = 'partner' in story && n < story.partner!.orders ? stories.find((s) => s.key === story.partner!.key)! : null;
      const total = round(story.price + (partner?.price ?? 0));
      const left = refunded ? 0 : total;
      orders.push({
        id: orderId, storeId, shopifyOrderId: `demo-order-${story.key}-${n}`, name, shopifyCreatedAt: at, processedAt: at, currencyCode, taxesIncluded: true, currentTotalAmount: left, currentSubtotalAmount: left, currentTotalDiscountsAmount: 0,
        currentShippingAmount: 0, currentTotalTaxAmount: 0, currentShippingTaxAmount: 0, currentSubtotalLineItemsQuantity: refunded ? 0 : partner ? 2 : 1, displayFinancialStatus: refunded ? 'REFUNDED' : 'PAID', displayFulfillmentStatus: 'FULFILLED', customerOrderIndex: 1, sourceName: 'web', rawJson: { demo: true },
      });
      lines.push({
        id: lineId, orderId, productId, variantId, shopifyProductId, shopifyVariantId, title: story.title, shopifyLineItemId: `demo-line-${story.key}-${n}`, quantity: 1, currentQuantity: refunded ? 0 : 1,
        originalUnitPrice: story.price, originalTotal: story.price, discountedTotal: story.price, discountedUnitPriceAfterAllDiscounts: story.price, totalDiscount: 0, discountAllocations: [], taxLines: [],
      });
      if (partner)
        lines.push({
          id: id(`line:${partner.key}:${n}`), orderId, productId: id(`story-product:${partner.key}`), variantId: id(`story-variant:${partner.key}`), shopifyProductId: `demo-product-${partner.key}`, shopifyVariantId: `demo-variant-${partner.key}`, title: partner.title,
          shopifyLineItemId: `demo-line-${partner.key}-${n}`, quantity: 1, currentQuantity: 1, originalUnitPrice: partner.price, originalTotal: partner.price, discountedTotal: partner.price, discountedUnitPriceAfterAllDiscounts: partner.price, totalDiscount: 0, discountAllocations: [], taxLines: [],
        });
      gateways.push({ storeId, orderId, gatewayKey: input.gateway.key, gatewayName: input.gateway.name, amount: total });
      if (input.scenario === 'courier') courierOrders.push({ orderId, name, processedAt: at, price: total, productIndex: 0, cod: false, sequence: sequence++ });
      if (refunded) refunds.push({ key: `${story.key}:${n}`, orderId, lineId, at: new Date(Math.min(now.getTime(), at.getTime() + 7 * 86_400_000)), price: story.price });
    }
  }
  await client.order.createMany({ data: orders });
  await client.orderLineItem.createMany({ data: lines });
  await client.orderPaymentGateway.createMany({ data: gateways });
  // Each came back into stock and was checked, so none waits on the page "Returns to check" and return costs stay known.
  for (const r of refunds)
    await client.refund.create({ data: {
      id: id(`refund:${r.key}`), orderId: r.orderId, shopifyRefundId: `demo-refund-${r.key}`, shopifyCreatedAt: r.at, processedAt: r.at, totalRefunded: r.price, currencyCode,
      lineItems: { create: { id: id(`refund-line:${r.key}`), orderLineItemId: r.lineId, quantity: 1, restocked: true, restockType: 'RETURN', price: r.price, subtotal: r.price, tax: 0 } },
    } });
  const checked = refunds.map((r) => ({ id: id(`return-check:${r.key}`), storeId, orderId: r.orderId, condition: 'RECOVERABLE' as const }));
  return { courierOrders, checked };
}
