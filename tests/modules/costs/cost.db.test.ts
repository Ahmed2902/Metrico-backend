import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Costs', myshopifyDomain: `cost-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Tee', status: 'ACTIVE' } });
  const variant = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${unique}`, title: 'M' } });
  const collection = await prisma.collection.create({ data: { storeId: store.id, shopifyCollectionId: `c-${unique}`, title: 'Summer' } });
  await prisma.productCollection.create({ data: { collectionId: collection.id, productId: product.id } });
  return { storeId: store.id, product, variant, collection };
}
async function order(s: Awaited<ReturnType<typeof setup>>, at: string, qty = 2) {
  return prisma.order.create({
    data: {
      storeId: s.storeId,
      shopifyOrderId: `gid://shopify/Order/${randomUUID()}`,
      name: '#1',
      shopifyCreatedAt: d(at),
      currencyCode: 'EGP',
      lineItems: {
        create: { shopifyLineItemId: randomUUID(), productId: s.product.id, variantId: s.variant.id, title: 'Tee', quantity: qty, currentQuantity: qty, discountedTotal: 400 },
      },
    },
  });
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.cogsOverride.deleteMany({ where: { storeId } });
    await prisma.costItem.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.productCollection.deleteMany({ where: { product: { storeId } } });
    await prisma.collection.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('cost model with a real database (AHM-179)', () => {
  const service = (now = '2026-03-10') => new CostService(undefined, () => d(now));

  it('a cost change today does not change the resolved cost of earlier orders, and Shopify cost history is effective-dated', async () => {
    const s = await setup();
    await prisma.variantCost.create({ data: { variantId: s.variant.id, amount: 50, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-01-01'), effectiveUntil: d('2026-02-01') } });
    await prisma.variantCost.create({ data: { variantId: s.variant.id, amount: 60, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-02-01') } });
    const early = await order(s, '2026-01-20');
    const later = await order(s, '2026-02-20');
    const svc = service();
    expect((await svc.orderCosts(s.storeId, early.id)).lines[0]!.cogs).toMatchObject({ unitCost: 50, source: 'SHOPIFY' });
    expect((await svc.orderCosts(s.storeId, later.id)).lines[0]!.cogs).toMatchObject({ unitCost: 60 });

    // A Metrico override from March 1 changes later orders only.
    await svc.setOverride(s.storeId, 'u1', { scopeType: 'VARIANT', scopeId: s.variant.id, amount: 90, effectiveFrom: d('2026-03-01') });
    const march = await order(s, '2026-03-05');
    expect((await svc.orderCosts(s.storeId, early.id)).lines[0]!.cogs).toMatchObject({ unitCost: 50 });
    expect((await svc.orderCosts(s.storeId, later.id)).lines[0]!.cogs).toMatchObject({ unitCost: 60 });
    expect((await svc.orderCosts(s.storeId, march.id)).lines[0]!.cogs).toMatchObject({ unitCost: 90, source: 'MANUAL' });

    // A second override ends the first instead of editing it, and history keeps both.
    await svc.setOverride(s.storeId, 'u1', { scopeType: 'VARIANT', scopeId: s.variant.id, amount: 95, effectiveFrom: d('2026-03-08') });
    expect((await svc.orderCosts(s.storeId, march.id)).lines[0]!.cogs).toMatchObject({ unitCost: 90 });
    const rows = await svc.listOverrides(s.storeId, { scopeType: 'VARIANT', scopeId: s.variant.id });
    expect(rows.map((r) => [r.amount, r.effectiveUntil?.toISOString() ?? null])).toEqual([
      [95, null],
      [90, d('2026-03-08').toISOString()],
    ]);
    await expect(svc.setOverride(s.storeId, 'u1', { scopeType: 'VARIANT', scopeId: s.variant.id, amount: 1, effectiveFrom: d('2026-03-08') })).rejects.toMatchObject({ code: 'COST_VERSION_ORDER' });
  });

  it('refuses a scope that is not in the store', async () => {
    const s = await setup();
    const other = await setup();
    await expect(service().setOverride(s.storeId, 'u', { scopeType: 'VARIANT', scopeId: other.variant.id, amount: 1 })).rejects.toMatchObject({ statusCode: 404, code: 'COST_SCOPE_NOT_FOUND' });
  });

  it('versions custom items, rejects overlapping same-name items and allows different names side by side', async () => {
    const s = await setup();
    const svc = service();
    const box = await svc.createItem(s.storeId, 'u', { name: 'Box', category: 'COGS', basis: 'PER_ORDER', amount: 8, scopeType: 'ALL_PRODUCTS', effectiveFrom: d('2026-01-01') });
    expect(box).toMatchObject({ version: 1, currencyCode: 'EGP' });
    await expect(svc.createItem(s.storeId, 'u', { name: 'box', category: 'COGS', basis: 'PER_ORDER', amount: 9, scopeType: 'ALL_PRODUCTS', effectiveFrom: d('2026-02-01') })).rejects.toMatchObject({ code: 'COST_ITEM_OVERLAP', statusCode: 409 });
    await svc.createItem(s.storeId, 'u', { name: 'Embroidery', category: 'COGS', basis: 'PER_UNIT', amount: 25, scopeType: 'COLLECTION', scopeId: s.collection.id, effectiveFrom: d('2026-01-01') });

    const v2 = await svc.newItemVersion(s.storeId, 'u', box.itemKey, { amount: 10, effectiveFrom: d('2026-03-01') });
    expect(v2).toMatchObject({ version: 2, amount: 10, itemKey: box.itemKey });
    const history = await svc.itemHistory(s.storeId, box.itemKey);
    expect(history.map((h) => [h.version, h.amount, h.effectiveUntil?.toISOString() ?? null])).toEqual([[1, 8, d('2026-03-01').toISOString()], [2, 10, null]]);

    const early = await order(s, '2026-02-10');
    const late = await order(s, '2026-03-05');
    expect((await svc.orderCosts(s.storeId, early.id)).totals).toMatchObject({ cogsCustom: 8 + 50 });
    expect((await svc.orderCosts(s.storeId, late.id)).totals).toMatchObject({ cogsCustom: 10 + 50 });
    expect((await svc.orderCosts(s.storeId, late.id)).orderItems[0]).toMatchObject({ name: 'Box', version: 2, source: 'MANUAL' });

    const ended = await svc.endItem(s.storeId, box.itemKey, d('2026-03-20'));
    expect(ended.effectiveUntil).toEqual(d('2026-03-20'));
    await expect(svc.endItem(s.storeId, box.itemKey, d('2026-03-25'))).rejects.toMatchObject({ code: 'COST_ALREADY_ENDED' });
    // Reusing the name after it ended is fine.
    await expect(svc.createItem(s.storeId, 'u', { name: 'Box', category: 'COGS', basis: 'PER_ORDER', amount: 12, scopeType: 'ALL_PRODUCTS', effectiveFrom: d('2026-04-01') })).resolves.toMatchObject({ version: 1 });
  });

  it('reports cost coverage for a range', async () => {
    const s = await setup();
    await prisma.variantCost.create({ data: { variantId: s.variant.id, amount: 50, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-02-01') } });
    await order(s, '2026-02-10'); // covered
    await order(s, '2026-01-10'); // before any cost: unknown
    const out = await service('2026-03-01').coverage(s.storeId, { from: '2026-01-01', to: '2026-03-01', days: 60 });
    expect(out).toMatchObject({ orders: 2, ordersFullyKnown: 1, units: 4, unitsKnown: 2, unitCoverage: 0.5, truncated: false });
  });

  it('treats a manual variant cost row as an override', async () => {
    const s = await setup();
    await prisma.variantCost.create({ data: { variantId: s.variant.id, amount: 50, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-01-01') } });
    await prisma.variantCost.create({ data: { variantId: s.variant.id, amount: 55, currency: 'EGP', source: 'MANUAL', effectiveFrom: d('2026-01-01') } });
    const o = await order(s, '2026-02-01');
    expect((await service().orderCosts(s.storeId, o.id)).lines[0]!.cogs).toMatchObject({ unitCost: 55, source: 'MANUAL' });
  });
});

describeDatabase('bulk cost as a share of price (AHM-313)', () => {
  const service = () => new CostService(undefined, () => new Date('2026-03-10T12:00:00.000Z'));

  async function second(s: Awaited<ReturnType<typeof setup>>, price: number | null) {
    const u = randomUUID();
    return prisma.productVariant.create({ data: { storeId: s.storeId, productId: s.product.id, shopifyVariantId: `v2-${u}`, title: 'L', price } });
  }

  it('sets only the missing costs, keeps a known one, reports the coverage, and undo restores the previous cost', async () => {
    const s = await setup();
    await prisma.productVariant.update({ where: { id: s.variant.id }, data: { price: 200 } });
    const other = await second(s, 300);
    const noPrice = await second(s, null);
    // `other` already has a merchant cost.
    const svc = service();
    await svc.setOverride(s.storeId, 'u1', { scopeType: 'VARIANT', scopeId: other.id, amount: 70, effectiveFrom: new Date('2026-03-01T00:00:00.000Z') });

    const before = await svc.listVariantCosts(s.storeId, { onlyMissing: false, page: 1, limit: 50 });
    expect(before.coverage).toEqual({ known: 1, total: 3, missing: 2 });
    expect((await svc.listVariantCosts(s.storeId, { onlyMissing: true, page: 1, limit: 50 })).variants).toHaveLength(2);

    const done = await svc.applyBulkPercent(s.storeId, 'u1', { filter: { onlyMissing: false }, percent: 40, replaceExisting: false });
    expect(done.counts).toMatchObject({ applied: 1, skippedNoPrice: 1, skippedHasCost: 1 });
    const after = await svc.listVariantCosts(s.storeId, { onlyMissing: false, page: 1, limit: 50 });
    const byId = new Map(after.variants.map((r) => [r.variantId, r]));
    expect(byId.get(s.variant.id)).toMatchObject({ unitCost: 80, hasCost: true, setAsPercentOfPrice: 40 });
    expect(byId.get(other.id)).toMatchObject({ unitCost: 70, setAsPercentOfPrice: null });
    expect(byId.get(noPrice.id)).toMatchObject({ unitCost: null, hasCost: false });

    // Replace the merchant's cost on request, then undo: the earlier cost and its dates come back.
    const replaced = await svc.applyBulkPercent(s.storeId, 'u1', { variantIds: [other.id], percent: 50, replaceExisting: true });
    expect(replaced.counts.applied).toBe(1);
    expect((await svc.unitCostsAt(s.storeId, [{ variantId: other.id, productId: s.product.id }])).get(other.id)!.unitCost).toBe(150);
    expect(await svc.undoBulkPercent(s.storeId, replaced.batchId)).toMatchObject({ restored: 1, changedSince: [] });
    expect((await svc.unitCostsAt(s.storeId, [{ variantId: other.id, productId: s.product.id }])).get(other.id)!.unitCost).toBe(70);
    const restored = await prisma.cogsOverride.findFirst({ where: { scopeId: other.id, amount: 70 } });
    expect(restored?.effectiveUntil).toBeNull();

    // Undo of the first batch removes the estimate.
    await svc.undoBulkPercent(s.storeId, done.batchId);
    expect((await svc.listVariantCosts(s.storeId, { onlyMissing: false, page: 1, limit: 50 })).coverage.known).toBe(1);
    await expect(svc.undoBulkPercent(s.storeId, done.batchId)).rejects.toMatchObject({ code: 'COST_BATCH_NOT_FOUND' });
  });

  it('leaves a variant alone that was changed again after the batch', async () => {
    const s = await setup();
    await prisma.productVariant.update({ where: { id: s.variant.id }, data: { price: 200 } });
    const svc = service();
    const done = await svc.applyBulkPercent(s.storeId, 'u1', { variantIds: [s.variant.id], percent: 40, replaceExisting: false });
    const later = new CostService(undefined, () => new Date('2026-03-11T12:00:00.000Z'));
    await later.setOverride(s.storeId, 'u1', { scopeType: 'VARIANT', scopeId: s.variant.id, amount: 55, effectiveFrom: new Date('2026-03-11T12:00:00.000Z') });
    expect(await svc.undoBulkPercent(s.storeId, done.batchId)).toMatchObject({ restored: 0, changedSince: [s.variant.id] });
  });
});
