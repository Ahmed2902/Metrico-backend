import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { purchaseCreateSchema } from '../../../src/modules/inventory/purchase.schema.js';
import { StockPurchaseService } from '../../../src/modules/inventory/purchase.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const service = new StockPurchaseService(undefined, () => new Date('2026-03-10T12:00:00.000Z'));

/** A product typed at 90, with 20 pieces counted on 1 March and 50 more on the morning of the 10th, when the order came in. */
async function setup(over: Record<string, unknown> = {}) {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Buying', myshopifyDomain: `pc-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', ...over } });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Shirt', status: 'ACTIVE' } });
  const variant = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${unique}`, title: 'M' } });
  await prisma.variantCost.create({ data: { variantId: variant.id, amount: 90, currency: 'EGP', source: 'MANUAL', effectiveFrom: new Date('2026-01-01'), createdAt: new Date('2026-01-01') } });
  const location = await prisma.location.create({ data: { storeId: store.id, shopifyLocationId: `loc-${unique}`, name: 'Shop', fulfillsOnlineOrders: true } });
  const item = await prisma.inventoryItem.create({ data: { storeId: store.id, variantId: variant.id, shopifyInventoryItemId: `i-${unique}`, tracked: true } });
  for (const [observedAt, available] of [['2026-03-01T10:00:00Z', 20], ['2026-03-10T08:00:00Z', 70]] as const)
    await prisma.inventorySnapshot.create({ data: { inventoryItemId: item.id, locationId: location.id, observedAt: new Date(observedAt), available, onHand: available, incoming: 0, committed: 0, reserved: 0, damaged: 0, safetyStock: 0, qualityControl: 0, source: 'INITIAL_SYNC' } });
  return { storeId: store.id, productId: product.id, variantId: variant.id };
}
type Shop = Awaited<ReturnType<typeof setup>>;
const buy = async (s: Shop, over: Record<string, unknown> = {}) =>
  (await service.create(s.storeId, null, purchaseCreateSchema.parse({ supplierName: 'Nile', orderDate: '2026-03-02', expectedArrivalDate: null, notes: null, status: 'ORDERED', freightAmount: 500, lines: [{ variantId: s.variantId, title: 'Shirt', units: 50, unitCost: 150 }], ...over }))).purchase;
const costOf = async (s: Shop, at: string) => {
  const order = await prisma.order.create({
    data: { storeId: s.storeId, shopifyOrderId: randomUUID(), name: '#1', shopifyCreatedAt: new Date(at), currencyCode: 'EGP', lineItems: { create: { shopifyLineItemId: randomUUID(), productId: s.productId, variantId: s.variantId, title: 'Shirt', quantity: 2, currentQuantity: 2, discountedTotal: 400 } } },
  });
  return (await new CostService().orderCosts(s.storeId, order.id)).lines[0]!.cogs;
};

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.stockPurchase.deleteMany({ where: { storeId } });
    await prisma.cogsOverride.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.inventorySnapshot.deleteMany({ where: { inventoryItem: { storeId } } });
    await prisma.inventoryItem.deleteMany({ where: { storeId } });
    await prisma.location.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('A stock order that arrives sets what a unit costs', () => {
  it('averages with the stock of the evening before, from the start of that day in the store', async () => {
    const s = await setup();
    const purchase = await buy(s);
    expect(await costOf(s, '2026-03-10T12:00:00Z')).toMatchObject({ unitCost: 90, source: 'MANUAL' });
    const received = await service.setStatus(s.storeId, purchase.id, { status: 'RECEIVED' });
    expect(received).toMatchObject({ setsProductCost: true, total: 8000, lines: [{ landedUnitCost: 160 }] });
    expect((await prisma.stockPurchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).stockBefore).toBe(20);
    // (20 × 90 + 50 × 160) / 70 = 140. Midnight in Cairo is 22:00 UTC the day before.
    expect(await costOf(s, '2026-03-09T22:00:00Z')).toMatchObject({ unitCost: 140, total: 280, source: 'STOCK_ORDER' });
    expect(await costOf(s, '2026-03-09T21:59:00Z')).toMatchObject({ unitCost: 90 });
    const today = await new CostService().unitCostsAt(s.storeId, [{ variantId: s.variantId, productId: s.productId }] as never, new Date('2026-03-10T12:00:00Z'));
    expect(JSON.stringify([...today.values()])).toContain('140');
  });

  it('follows a customs bill that comes later and tells the saved costs of the orders to be worked out again', async () => {
    const s = await setup();
    const { id } = await buy(s, { status: 'RECEIVED', receivedDate: '2026-03-10' });
    const state = () => prisma.productEconomicsState.findUniqueOrThrow({ where: { storeId: s.storeId } });
    expect((await state()).costsAffectedFrom).toEqual(new Date('2026-03-09T22:00:00.000Z'));
    await prisma.productEconomicsState.delete({ where: { storeId: s.storeId } });
    await service.setCosts(s.storeId, id, { customsAmount: 700 });
    expect((await costOf(s, '2026-03-10T12:00:00Z')).unitCost).toBe(150);
    await service.setCosts(s.storeId, id, { freightAmount: null, prices: [{ line: 0, unitCost: 146 }] });
    expect((await costOf(s, '2026-03-10T12:00:00Z')).unitCost).toBe(140);
    expect((await state()).costsAffectedFrom).toEqual(new Date('2026-03-09T22:00:00.000Z'));
  });

  it('gives way to a product cost typed afterwards', async () => {
    const s = await setup();
    await buy(s, { status: 'RECEIVED', receivedDate: '2026-03-10' });
    await prisma.cogsOverride.create({ data: { storeId: s.storeId, scopeType: 'VARIANT', scopeId: s.variantId, amount: 135, currencyCode: 'EGP', effectiveFrom: new Date('2026-03-11'), createdAt: new Date('2026-03-11') } });
    expect((await costOf(s, '2026-03-10T12:00:00Z')).unitCost).toBe(140);
    expect(await costOf(s, '2026-03-12T12:00:00Z')).toMatchObject({ unitCost: 135, source: 'MANUAL' });
  });

  it('takes off the VAT the business gets back', async () => {
    const s = await setup({ getsVatBack: true, unitCostVatPercent: 14, unitCostVatOnTop: true });
    await buy(s, { status: 'RECEIVED', receivedDate: '2026-03-10', vatAmount: 1000 });
    // The product cost of 90 was typed without VAT; the order cost 8,000 with 1,000 of VAT in it: (20 × 90 + 7,000) / 70.
    expect((await costOf(s, '2026-03-10T12:00:00Z')).unitCost).toBeCloseTo(125.714286, 5);
  });

  it('changes nothing for an order that was received before this was there', async () => {
    const s = await setup();
    const { id } = await buy(s, { status: 'RECEIVED', receivedDate: '2026-03-10' });
    await prisma.stockPurchase.update({ where: { id }, data: { costsFrom: null, costsRecordedAt: null } });
    expect((await service.setCosts(s.storeId, id, { customsAmount: 700 }))).toMatchObject({ setsProductCost: false, canSetProductCost: false });
    expect((await costOf(s, '2026-03-10T12:00:00Z')).unitCost).toBe(90);
  });
});
