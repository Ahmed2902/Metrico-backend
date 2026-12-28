import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays, startOfStoreDate } from '../../lib/store-dates.js';
import type { DemoCourierOrder } from './demo.courier.js';

const round = (value: number) => Math.round(value * 100) / 100;

/** First sequence of these orders, apart from the ad-sold and organic ones, so adding them changes nothing about any of those. */
const SEQUENCE = 2_000_000;
/** The lamp order, a lamp alone 16 days ago, that got a tenth of its price back. */
const GOODWILL_ORDER = 13;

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
  /** Money given back to a happy-to-keep-it buyer, no item sent back: it lowers the store's sales and no product's. */
  const goodwill: Array<{ orderId: string; at: Date; amount: number }> = [];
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
      const kept = story.key === 'lamp' && n === GOODWILL_ORDER ? round(story.price * 0.1) : 0;
      if (kept > 0) goodwill.push({ orderId, at: new Date(at.getTime() + 2 * 86_400_000), amount: kept });
      const left = refunded ? 0 : round(total - kept);
      orders.push({
        id: orderId, storeId, shopifyOrderId: `demo-order-${story.key}-${n}`, name, shopifyCreatedAt: at, processedAt: at, currencyCode, taxesIncluded: true, currentTotalAmount: left, currentSubtotalAmount: left, currentTotalDiscountsAmount: 0,
        currentShippingAmount: 0, currentTotalTaxAmount: 0, currentShippingTaxAmount: 0, currentSubtotalLineItemsQuantity: refunded ? 0 : partner ? 2 : 1, displayFinancialStatus: refunded ? 'REFUNDED' : kept > 0 ? 'PARTIALLY_REFUNDED' : 'PAID', displayFulfillmentStatus: 'FULFILLED', customerOrderIndex: 1, sourceName: 'web', rawJson: { demo: true },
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
  for (const back of goodwill)
    await client.refund.create({ data: { id: id('refund:goodwill'), orderId: back.orderId, shopifyRefundId: 'demo-refund-goodwill', shopifyCreatedAt: back.at, processedAt: back.at, totalRefunded: back.amount, shippingSubtotal: 0, shippingTax: 0, currencyCode } });
  const checked = refunds.map((r) => ({ id: id(`return-check:${r.key}`), storeId, orderId: r.orderId, condition: 'RECOVERABLE' as const }));
  return { courierOrders, checked };
}

/** Days ago the gift box below sold: before the 60 days that Home and Money compare, and inside the 90 days ad advice reads costs over. */
const GIFT_BOX_SALE_DAYS = [70, 72, 74, 76, 78, 80, 82, 84];

/**
 * A product whose cost was never filled in. It sold a little about ten weeks ago; today one campaign still advertises it, and its buyers buy
 * another product. So that campaign cannot be judged until the cost is there, a 90-day range has an Unknown profit, and the last 30 days
 * and the 30 before them stay known (docs/DEMO_DATA_MODE.md).
 */
export async function seedDemoProductWithoutCost(client: PrismaClient, input: {
  storeId: string; currencyCode: string; timeZone: string; today: string; now: Date; start: Date; id: (key: string) => string; averagePrice: number; locationId: string; collectionId: string; gateway: { key: string; name: string };
}) {
  const { storeId, currencyCode, id } = input;
  const price = round(input.averagePrice * 0.4), stock = 45;
  const product = { productId: id('story-product:giftbox'), variantId: id('story-variant:giftbox'), shopifyProductId: 'demo-product-giftbox', shopifyVariantId: 'demo-variant-giftbox', title: 'Demo · Gift box' };
  const itemId = id('story-item:giftbox');
  const courierOrders: DemoCourierOrder[] = [];
  await client.product.create({ data: { id: product.productId, storeId, shopifyProductId: product.shopifyProductId, title: product.title, handle: 'demo-giftbox', status: 'ACTIVE', tracksInventory: true, totalInventory: stock, publishedAt: input.start } });
  await client.productCollection.create({ data: { productId: product.productId, collectionId: input.collectionId } });
  await client.productVariant.create({ data: { id: product.variantId, storeId, productId: product.productId, shopifyVariantId: product.shopifyVariantId, title: 'Default', sku: 'DEMO-GIFTBOX', price, availableForSale: true, inventoryPolicy: 'DENY', inventoryQuantity: stock } });
  await client.inventoryItem.create({ data: { id: itemId, storeId, variantId: product.variantId, shopifyInventoryItemId: 'demo-item-giftbox', tracked: true } });
  await client.inventoryLevelCurrent.create({ data: { inventoryItemId: itemId, locationId: input.locationId, available: stock, onHand: stock, lastReconciledAt: input.now } });
  for (const [n, daysAgo] of GIFT_BOX_SALE_DAYS.entries()) {
    const orderId = id(`order:giftbox:${n}`);
    const at = new Date(startOfStoreDate(addDateDays(input.today, -daysAgo), input.timeZone).getTime() + 13 * 3_600_000);
    await client.order.create({ data: {
      id: orderId, storeId, shopifyOrderId: `demo-order-giftbox-${n}`, name: `Demo #giftbox-${n}`, shopifyCreatedAt: at, processedAt: at, currencyCode, taxesIncluded: true, currentTotalAmount: price, currentSubtotalAmount: price,
      currentTotalDiscountsAmount: 0, currentShippingAmount: 0, currentTotalTaxAmount: 0, currentShippingTaxAmount: 0, currentSubtotalLineItemsQuantity: 1, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED',
      customerOrderIndex: 1, sourceName: 'web', rawJson: { demo: true },
      lineItems: { create: {
        id: id(`line:giftbox:${n}`), ...product, shopifyLineItemId: `demo-line-giftbox-${n}`, quantity: 1, currentQuantity: 1, originalUnitPrice: price, originalTotal: price, discountedTotal: price,
        discountedUnitPriceAfterAllDiscounts: price, totalDiscount: 0, discountAllocations: [], taxLines: [],
      } },
    } });
    await client.orderPaymentGateway.create({ data: { storeId, orderId, gatewayKey: input.gateway.key, gatewayName: input.gateway.name, amount: price } });
    courierOrders.push({ orderId, name: `Demo #giftbox-${n}`, processedAt: at, price, productIndex: 0, cod: false, sequence: 2 * SEQUENCE + n });
  }
  // Money given back on the first of them, read before Metrico asked Shopify how much of it was shipping: sales of that day are Unknown.
  const first = new Date(startOfStoreDate(addDateDays(input.today, 1 - GIFT_BOX_SALE_DAYS[0]!), input.timeZone).getTime() + 13 * 3_600_000);
  await client.refund.create({ data: { id: id('refund:unread'), orderId: id('order:giftbox:0'), shopifyRefundId: 'demo-refund-unread', shopifyCreatedAt: first, processedAt: first, totalRefunded: round(price * 0.1), currencyCode } });
  return { linked: { ...product, handle: 'demo-giftbox', price }, courierOrders };
}
