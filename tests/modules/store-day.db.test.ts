import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../src/lib/prisma.js';
import { DeliveryHealthRepository } from '../../src/modules/delivery-health/delivery-health.repository.js';
import { InventoryRepository } from '../../src/modules/inventory/inventory.repository.js';
import { StorefrontRepository } from '../../src/modules/storefront/storefront.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const TIME_ZONE = 'Africa/Cairo';
const storeIds: string[] = [];

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.conversionDelivery.deleteMany({ where: { storeId } });
    await prisma.conversionDestination.deleteMany({ where: { storeId } });
    await prisma.storefrontSession.deleteMany({ where: { storeId } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.shopifyConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

/** One order, one storefront session and one purchase delivery at each instant. */
async function setup(instants: Date[]) {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Store day', myshopifyDomain: `day-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: TIME_ZONE } });
  storeIds.push(store.id);
  await prisma.shopifyConnection.create({ data: { storeId: store.id, status: 'ACTIVE', accessTokenCiphertext: 'x', apiVersion: '2026-01', installedAt: new Date('2026-01-01T00:00:00.000Z') } });
  const destination = await prisma.conversionDestination.create({ data: { storeId: store.id, provider: 'META', externalId: `px-${unique}`, status: 'ACTIVE', configJson: { deliveryMode: 'LIVE' } } });
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Tee', status: 'ACTIVE' } });
  const variant = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${unique}`, title: 'Default' } });
  for (const instant of instants) {
    const order = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: instant, currencyCode: 'EGP', currentTotalAmount: 100 } });
    await prisma.orderLineItem.create({ data: { orderId: order.id, productId: product.id, variantId: variant.id, shopifyLineItemId: `li-${randomUUID()}`, title: 'Tee', quantity: 1, currentQuantity: 1 } });
    await prisma.conversionDelivery.create({ data: { storeId: store.id, destinationId: destination.id, provider: 'META', eventKey: randomUUID(), eventName: 'PURCHASE', eventAt: instant, status: 'DELIVERED', sourceOrderId: order.id } as never });
    await prisma.storefrontSession.create({ data: { storeId: store.id, browserSessionId: randomUUID(), startedAt: instant, endedAt: instant, lastSourceReceivedAt: instant, eventCount: 1, retentionExpiresAt: new Date('2027-12-01T00:00:00.000Z') } as never });
  }
  return { storeId: store.id, variantId: variant.id };
}

describeDatabase('Store-local days around midnight, with a real database', () => {
  it.each([
    // Cairo is UTC+2 in winter and UTC+3 in summer.
    { season: 'winter', beforeMidnight: '2026-03-09T21:30:00.000Z', afterMidnight: '2026-03-09T22:30:00.000Z', days: ['2026-03-09', '2026-03-10'] },
    { season: 'summer', beforeMidnight: '2026-07-09T20:30:00.000Z', afterMidnight: '2026-07-09T21:30:00.000Z', days: ['2026-07-09', '2026-07-10'] },
  ])('puts 23:30 on its own day and 00:30 on the next one in $season', async ({ beforeMidnight, afterMidnight, days }) => {
    const instants = [new Date(beforeMidnight), new Date(afterMidnight)];
    const s = await setup(instants);
    const from = new Date(instants[0]!.getTime() - 86_400_000);
    const to = new Date(instants[1]!.getTime() + 86_400_000);
    const health = new DeliveryHealthRepository();

    const demand = await new InventoryRepository().dailyDemand({ storeId: s.storeId, timezone: TIME_ZONE, variantIds: [s.variantId], from, to });
    expect(demand.map((r) => [r.date, r.units]).sort()).toEqual(days.map((day) => [day, 1]));

    const sessions = await new StorefrontRepository().funnelRows(s.storeId, from, to, TIME_ZONE);
    expect(sessions.map((r) => r.day).sort()).toEqual(days);

    const deliveries = await health.deliveryRows(s.storeId, from, to, TIME_ZONE, to);
    expect(deliveries.map((r) => r.day).sort()).toEqual(days);

    const gap = (await health.orderGapDaily(s.storeId, from, to, TIME_ZONE)).filter((r) => r.provider === 'META');
    expect(gap.map((r) => [r.day, r.orders])).toEqual(days.map((day) => [day, 1]));
  });
});
