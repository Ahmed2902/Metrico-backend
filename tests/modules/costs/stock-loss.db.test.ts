import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { StockLossRepository } from '../../../src/modules/costs/stock-loss.repository.js';
import { StockLossService } from '../../../src/modules/costs/stock-loss.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const NOW = () => new Date('2026-03-10T12:00:00.000Z');
const storeIds: string[] = [];
const service = new StockLossService(new StockLossRepository(), new CostService(), NOW);

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Losing', myshopifyDomain: `sl-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Shirt', status: 'ACTIVE' } });
  const variant = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${unique}`, title: 'M' } });
  // 90 until the end of 5 March in Cairo, then 120.
  await prisma.variantCost.create({ data: { variantId: variant.id, amount: 90, currency: 'EGP', source: 'MANUAL', effectiveFrom: new Date('2026-01-01'), effectiveUntil: new Date('2026-03-05T22:00:00Z'), createdAt: new Date('2026-01-01') } });
  await prisma.variantCost.create({ data: { variantId: variant.id, amount: 120, currency: 'EGP', source: 'MANUAL', effectiveFrom: new Date('2026-03-05T22:00:00Z') } });
  return { storeId: store.id, variantId: variant.id };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.stockLoss.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('lost or damaged stock in the database', () => {
  it('is a cost of its day at the cost of that day, and gone from the profit once it is removed', async () => {
    const s = await setup();
    const before = await service.create(s.storeId, 'u', { date: '2026-03-05', variantId: s.variantId, units: 2, reason: 'DAMAGED', notes: ' ' });
    await service.create(s.storeId, 'u', { date: '2026-03-06', variantId: s.variantId, units: 1, reason: 'LOST' });
    expect(before).toMatchObject({ title: 'Shirt · M', unitCost: 90, amount: 180, costTyped: false });
    const costs = new OperatingCostService(undefined, NOW, undefined, undefined, service);
    const oneOff = async () => (await costs.operating(s.storeId, { from: '2026-03-01', to: '2026-03-10', days: 10 })).totals.oneOff;
    expect(await oneOff()).toBe(300);
    await service.remove(s.storeId, 'u', before.id);
    expect(await oneOff()).toBe(120);
    await expect(service.remove(s.storeId, 'u', before.id)).rejects.toMatchObject({ code: 'STOCK_LOSS_NOT_FOUND' });
    expect(await prisma.stockLoss.count({ where: { storeId: s.storeId } })).toBe(2);
  });

  it('saves the same request once, and no store reaches the product or the entry of another', async () => {
    const [a, b] = [await setup(), await setup()];
    const input = { clientRequestId: randomUUID(), date: '2026-03-06', variantId: a.variantId, units: 1, reason: 'LOST' as const };
    const [first, again] = await Promise.all([service.create(a.storeId, 'u', input), service.create(a.storeId, 'u', input)]);
    expect(again.id).toBe(first.id);
    await expect(service.create(b.storeId, 'u', { ...input, clientRequestId: randomUUID() })).rejects.toMatchObject({ code: 'VARIANT_NOT_FOUND' });
    await expect(service.remove(b.storeId, 'u', first.id)).rejects.toMatchObject({ code: 'STOCK_LOSS_NOT_FOUND' });
    expect((await service.list(b.storeId, { days: 30 })).losses).toEqual([]);
    expect((await service.list(a.storeId, { days: 30 })).units).toBe(1);
  });
});
