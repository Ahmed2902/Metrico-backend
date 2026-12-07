import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { DemandService } from '../../../src/modules/inventory/demand.service.js';
import { ForecastService } from '../../../src/modules/inventory/forecast.service.js';
import { createInventoryFindingSource } from '../../../src/modules/inventory/inventory-findings.source.js';
import { PlanningService } from '../../../src/modules/inventory/planning.service.js';
import { ValuationService } from '../../../src/modules/inventory/valuation.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00.000Z');
const EPOCH = new Date('2026-01-01T00:00:00.000Z');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Findings', myshopifyDomain: `fnd-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const web = await prisma.location.create({ data: { storeId: store.id, shopifyLocationId: `loc-${unique}`, name: 'Warehouse', fulfillsOnlineOrders: true } });
  const variant = async (key: string, available: number, cost: number) => {
    const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${key}-${unique}`, title: `Product ${key}`, status: 'ACTIVE' } });
    const v = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${key}-${unique}`, title: 'Default', sku: `SKU-${key}` } });
    const item = await prisma.inventoryItem.create({ data: { storeId: store.id, variantId: v.id, shopifyInventoryItemId: `ii-${key}-${unique}`, tracked: true } });
    await prisma.inventoryLevelCurrent.create({ data: { inventoryItemId: item.id, locationId: web.id, available, onHand: available } });
    await prisma.inventorySnapshot.create({ data: { inventoryItemId: item.id, locationId: web.id, available, onHand: available, committed: 0, incoming: 0, reserved: 0, damaged: 0, safetyStock: 0, qualityControl: 0, observedAt: new Date('2026-02-01T08:00:00Z'), source: 'INITIAL_SYNC' } });
    await prisma.variantCost.create({ data: { variantId: v.id, amount: cost, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: EPOCH } });
    return { product, variant: v };
  };
  const sell = async (v: { id: string; productId: string }, day: string, quantity: number) => {
    const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: `#${randomUUID().slice(0, 4)}`, shopifyCreatedAt: new Date(`${day}T12:00:00.000Z`), currencyCode: 'EGP', currentTotalAmount: 100 } });
    await prisma.orderLineItem.create({ data: { orderId: o.id, productId: v.productId, variantId: v.id, shopifyLineItemId: `li-${randomUUID()}`, title: 'Line', quantity, currentQuantity: quantity } });
  };
  // Fast: two a day for 28 days with 8 in stock: 4 days of cover, shorter than any lead time.
  const fast = await variant('Fast', 8, 40);
  // Steady: one a day with 200 in stock: plenty of cover.
  const steady = await variant('Steady', 200, 10);
  // Thin: three sales in 28 days, 3 in stock: too few units to trust the pace.
  const thin = await variant('Thin', 3, 10);
  for (let i = 0; i < 28; i += 1) {
    const day = new Date(Date.UTC(2026, 1, 10 + i)).toISOString().slice(0, 10);
    await sell(fast.variant, day, 2);
    await sell(steady.variant, day, 1);
  }
  for (const day of ['2026-02-12', '2026-02-20', '2026-03-02']) await sell(thin.variant, day, 1);
  return { storeId: store.id, fast, steady, thin };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.inventoryForecastSnapshot.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.inventorySnapshot.deleteMany({ where: { inventoryItem: { storeId } } });
    await prisma.inventoryLevelCurrent.deleteMany({ where: { inventoryItem: { storeId } } });
    await prisma.inventoryItem.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.location.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

const planning = new PlanningService();
const forecast = new ForecastService(new DemandService(undefined, async () => [], () => NOW), planning);
const valuation = new ValuationService(forecast, new CostService(undefined, () => NOW), planning, undefined, undefined, () => NOW);

describeDatabase('Inventory findings with a real database (AHM-201)', () => {
  it('raise findings for the variant that runs out, from the same numbers as the forecast, and none below the evidence gates', async () => {
    const s = await setup();
    const productAds = { detail: vi.fn().mockResolvedValue({ current: { advertising: { spend: 900 } }, mapping: { confidence: 0.9, merchantConfirmed: true, exactMappedAdCount: 1 } }) };
    const drafts = await createInventoryFindingSource({ forecast, valuation, productAds: productAds as never })(s.storeId, NOW);

    const byRule = (rule: string) => drafts.filter((d) => d.ruleId === rule);
    expect(byRule('inventory_stockout_before_restock').map((d) => d.entityId)).toEqual([s.fast.variant.id]);
    expect(byRule('inventory_ads_on_low_stock').map((d) => d.entityId)).toEqual([s.fast.product.id]);
    // The steady variant has plenty of cover, and the thin one sold too few units to trust its pace.
    expect(drafts.some((d) => d.entityId === s.steady.variant.id || d.entityId === s.thin.variant.id)).toBe(false);
    expect(productAds.detail).toHaveBeenCalledTimes(1);

    // The finding's numbers are the forecast's.
    const detail = await forecast.detail(s.storeId, s.fast.variant.id);
    expect(byRule('inventory_stockout_before_restock')[0]!.evidence).toMatchObject({ stockAvailable: detail.item.forecast.stock!.available, daysOfCover: detail.item.forecast.daysOfCover, unitsPerDay: detail.item.forecast.unitsPerDay });

    // The source also stored the day's forecast for the trend.
    expect(await prisma.inventoryForecastSnapshot.count({ where: { storeId: s.storeId } })).toBeGreaterThan(0);
  });
});
