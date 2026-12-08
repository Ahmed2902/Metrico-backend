import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { inventoryPlanningService } from '../../../src/modules/intelligence/index.js';
import { DemandService } from '../../../src/modules/inventory/demand.service.js';
import { ForecastService } from '../../../src/modules/inventory/forecast.service.js';
import { PlanningService } from '../../../src/modules/inventory/planning.service.js';
import { ValuationService } from '../../../src/modules/inventory/valuation.service.js';
import { InventoryMcpToolExecutor } from '../../../src/modules/mcp/tools/inventory-mcp-tools.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00.000Z');
const EPOCH = new Date('2026-01-01T00:00:00.000Z');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Valuation', myshopifyDomain: `val-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const web = await prisma.location.create({ data: { storeId: store.id, shopifyLocationId: `loc-${unique}`, name: 'Warehouse', fulfillsOnlineOrders: true } });
  const variant = async (key: string, tracked: boolean, available: number, opts: { cost?: number; costCurrency?: string } = {}) => {
    const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${key}-${unique}`, title: `Product ${key}`, status: 'ACTIVE' } });
    const v = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${key}-${unique}`, title: 'Default', sku: `SKU-${key}` } });
    const item = await prisma.inventoryItem.create({ data: { storeId: store.id, variantId: v.id, shopifyInventoryItemId: `ii-${key}-${unique}`, tracked } });
    await prisma.inventoryLevelCurrent.create({ data: { inventoryItemId: item.id, locationId: web.id, available, onHand: available } });
    if (tracked) await prisma.inventorySnapshot.create({ data: { inventoryItemId: item.id, locationId: web.id, available: Math.max(available, 1), onHand: Math.max(available, 1), committed: 0, incoming: 0, reserved: 0, damaged: 0, safetyStock: 0, qualityControl: 0, observedAt: new Date('2026-02-01T08:00:00Z'), source: 'INITIAL_SYNC' } });
    if (opts.cost !== undefined) await prisma.variantCost.create({ data: { variantId: v.id, amount: opts.cost, currency: opts.costCurrency ?? 'EGP', source: 'SHOPIFY', effectiveFrom: EPOCH } });
    return { product, variant: v };
  };
  const sell = async (v: { id: string; productId: string }, day: string, quantity: number) => {
    const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: `#${randomUUID().slice(0, 4)}`, shopifyCreatedAt: new Date(`${day}T12:00:00.000Z`), currencyCode: 'EGP', currentTotalAmount: 100 } });
    await prisma.orderLineItem.create({ data: { orderId: o.id, productId: v.productId, variantId: v.id, shopifyLineItemId: `li-${randomUUID()}`, title: 'Line', quantity, currentQuantity: quantity } });
  };
  // A: sells one a day, 10 in stock, Shopify cost 50.
  const a = await variant('A', true, 10, { cost: 50 });
  for (let i = 0; i < 28; i += 1) await sell(a.variant, new Date(Date.UTC(2026, 1, 10 + i)).toISOString().slice(0, 10), 1);
  // B: one unit sold in 28 days, 100 in stock, cost 20: slow-moving.
  const b = await variant('B', true, 100, { cost: 20 });
  await sell(b.variant, '2026-03-01', 1);
  // C: 5 in stock and no cost anywhere.
  const c = await variant('C', true, 5);
  // D: a gift card Shopify does not track.
  const d = await variant('D', false, 0, { cost: 1 });
  // E: Shopify cost 25, a Metrico override of 30, and a box of 2 EGP per unit on this product: 4 x 32.
  const e = await variant('E', true, 4, { cost: 25 });
  await prisma.cogsOverride.create({ data: { storeId: store.id, scopeType: 'VARIANT', scopeId: e.variant.id, amount: 30, currencyCode: 'EGP', effectiveFrom: EPOCH } });
  await prisma.costItem.create({ data: { storeId: store.id, itemKey: randomUUID(), version: 1, name: 'Box', category: 'COGS', basis: 'PER_UNIT', amount: 2, currencyCode: 'EGP', scopeType: 'PRODUCT', scopeId: e.product.id, effectiveFrom: EPOCH } });
  // F: oversold.
  const f = await variant('F', true, -3, { cost: 9 });
  // G: cost in dollars in an EGP store.
  const g = await variant('G', true, 2, { cost: 5, costCurrency: 'USD' });
  const summer = await prisma.collection.create({ data: { storeId: store.id, shopifyCollectionId: `col-${unique}`, title: 'Summer' } });
  for (const p of [a.product, b.product, c.product]) await prisma.productCollection.create({ data: { collectionId: summer.id, productId: p.id } });
  return { storeId: store.id, a, b, c, d, e, f, g, summer };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.productCollection.deleteMany({ where: { collection: { storeId } } });
    await prisma.collection.deleteMany({ where: { storeId } });
    await prisma.costItem.deleteMany({ where: { storeId } });
    await prisma.cogsOverride.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.inventoryForecastSnapshot.deleteMany({ where: { storeId } });
    await prisma.inventoryPlanningHistory.deleteMany({ where: { storeId } });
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

const costs = new CostService(undefined, () => NOW);
const planning = new PlanningService();
const forecast = new ForecastService(new DemandService(undefined, async () => [], () => NOW), planning);
const valuation = () => new ValuationService(forecast, costs, planning, undefined, undefined, () => NOW);

describeDatabase('Inventory valuation with a real database (AHM-200)', () => {
  it('values stock with the cost model: override beats Shopify, custom per-unit COGS is added, unknown is never 0', async () => {
    const s = await setup();
    const res = await valuation().read(s.storeId, { limit: '100' });
    const byTitle = new Map((res.items as Array<{ product: { title: string }; unitCost: Record<string, unknown>; value: Record<string, unknown>; stock: Record<string, unknown>; slowMoving: { state: string } | null }>).map((i) => [i.product.title, i]));

    expect(byTitle.get('Product A')).toMatchObject({ value: { amount: 500, state: 'KNOWN' }, unitCost: { amount: 50, source: 'SHOPIFY' }, slowMoving: { state: 'NOT_SLOW' } });
    expect(byTitle.get('Product B')).toMatchObject({ value: { amount: 2000, state: 'KNOWN' }, slowMoving: { state: 'SLOW' } });
    expect(byTitle.get('Product C')).toMatchObject({ value: { amount: null, state: 'UNKNOWN' }, unitCost: { state: 'UNKNOWN', amount: null, reason: 'NO_COST' } });
    expect(byTitle.get('Product D')).toMatchObject({ stock: { state: 'UNKNOWN' }, value: { amount: null, state: 'UNKNOWN' } });
    expect(byTitle.get('Product E')).toMatchObject({ value: { amount: 128, state: 'KNOWN' }, unitCost: { amount: 32, baseCost: 30, customCost: 2, source: 'MANUAL', customItems: [expect.objectContaining({ name: 'Box', amount: 2 })] } });
    expect(byTitle.get('Product F')).toMatchObject({ stock: { available: -3, units: 0, oversold: true }, value: { amount: 0, state: 'KNOWN' } });
    expect(byTitle.get('Product G')).toMatchObject({ value: { amount: null, state: 'UNKNOWN' }, unitCost: { reason: 'CURRENCY_MISMATCH' } });

    // Known: A 500 + B 2000 + E 128. Unknown cost: C (5 units) and G (2 units). Untracked D has no count.
    expect(res.totals).toMatchObject({ variants: 7, units: 121, value: { amount: 2628, state: 'PARTIAL' }, oversoldVariants: 1 });
    expect(res.totals.coverage).toEqual({ unitCoverage: 0.9421, unitsKnownCost: 114, unitsUnknownCost: 7, variantsStockUnknown: 1 });
    expect(res.asOf).toMatchObject({ currency: 'EGP', timezone: 'Africa/Cairo' });
    // Slow-moving: B (100 units, 2000) and E (no sales, 128). C has no cost and G neither: not summed.
    expect(res.slowMoving).toMatchObject({ days: 90, units: 104, value: 2128 });
    expect(res.slowMoving.shareOfValue).toBe(0.8097);
  });

  it('uses the same resolver as order costing, not a second one', async () => {
    const s = await setup();
    const units = await costs.unitCostsAt(s.storeId, [{ variantId: s.e.variant.id, productId: s.e.product.id }, { variantId: s.a.variant.id, productId: s.a.product.id }], NOW);
    // The same variant ordered right now: the order's COGS (unit cost plus per-unit custom COGS) is the unit cost.
    const order = await prisma.order.create({ data: { storeId: s.storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#9999', shopifyCreatedAt: NOW, currencyCode: 'EGP', currentTotalAmount: 100 } });
    await prisma.orderLineItem.create({ data: { orderId: order.id, productId: s.e.product.id, variantId: s.e.variant.id, shopifyLineItemId: `li-${randomUUID()}`, title: 'Line', quantity: 1, currentQuantity: 1 } });
    const resolved = await costs.orderCosts(s.storeId, order.id);
    expect(units.get(s.e.variant.id)!.unitCost).toBe(resolved.totals.cogsTotal);
    expect(units.get(s.e.variant.id)!.unitCost).toBe(32);
    expect(units.get(s.a.variant.id)!.unitCost).toBe(50);
  });

  it('groups by product and by collection, with coverage per group', async () => {
    const s = await setup();
    const byProduct = (await valuation().read(s.storeId, { groupBy: 'product', limit: '100' })).items as Array<{ title: string; value: { amount: number | null; state: string }; coverage: { unitCoverage: number | null } }>;
    expect(byProduct.map((p) => p.title).slice(0, 3)).toEqual(['Product B', 'Product A', 'Product E']); // by value, unknown last
    expect(byProduct.find((p) => p.title === 'Product C')).toMatchObject({ value: { amount: null, state: 'UNKNOWN' }, coverage: { unitCoverage: 0 } });
    const byCollection = (await valuation().read(s.storeId, { groupBy: 'collection' })).items as Array<{ title: string; products?: number; variants: number; units: number; value: { amount: number; state: string }; coverage: { unitCoverage: number; unitsUnknownCost: number } }>;
    expect(byCollection).toHaveLength(1);
    expect(byCollection[0]).toMatchObject({ title: 'Summer', variants: 3, units: 115, value: { amount: 2500, state: 'PARTIAL' }, coverage: { unitsUnknownCost: 5 } });
    expect(byCollection[0]!.coverage.unitCoverage).toBeCloseTo(110 / 115, 4);
  });

  it('can list only one product\u2019s variants, while the totals stay store-wide', async () => {
    const s = await setup();
    const all = await valuation().read(s.storeId, { limit: '100' });
    const only = await valuation().read(s.storeId, { limit: '100', productId: s.e.product.id });
    const items = only.items as Array<{ product: { id: string } }>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.product.id === s.e.product.id)).toBe(true);
    expect(items.length).toBeLessThan(all.items.length);
    expect(only.totals).toEqual(all.totals);
  });

  it('follows the store’s slow-moving setting and a per-request one, and can show only slow stock', async () => {
    const s = await setup();
    // A has 10 days of cover. At 5 days it becomes slow-moving too.
    expect((await valuation().read(s.storeId, { slowMovingDays: '5' })).slowMoving).toMatchObject({ days: 5, value: 2628 });
    await inventoryPlanningService.update(s.storeId, { inventoryRestockLeadTimeDays: 14, inventoryLowStockThreshold: 5, inventorySlowMovingDays: 5 }, 'u');
    expect((await valuation().read(s.storeId, {})).slowMoving).toMatchObject({ days: 5, value: 2628 });
    const only = await valuation().read(s.storeId, { onlySlowMoving: 'true', slowMovingDays: '90' });
    expect(only.pagination.total).toBe(4); // B, E, and C and G (no sales; their cost is unknown but they are still slow-moving)
    expect((await valuation().read(s.storeId, { variantId: s.a.variant.id })).items).toHaveLength(1);
    await expect(valuation().read(s.storeId, { slowMovingDays: '0' })).rejects.toThrow();
  });

  it('is empty for a store with no stock, and the inventory tool returns the same numbers as the service', async () => {
    const s = await setup();
    const tool = new InventoryMcpToolExecutor(undefined, undefined, undefined, undefined, valuation());
    expect(await tool.call(s.storeId, 'metrico_get_inventory', { view: 'valuation', groupBy: 'product', slowMovingDays: 30, limit: 5 })).toEqual(await valuation().read(s.storeId, { groupBy: 'product', slowMovingDays: 30, limit: 5 }));
    await expect(tool.call(s.storeId, 'metrico_get_inventory', { view: 'valuation', groupBy: 'brand' })).rejects.toThrow();
    const unique = randomUUID();
    const empty = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Empty', myshopifyDomain: `empty-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
    storeIds.push(empty.id);
    const res = await valuation().read(empty.id, {});
    expect(res.totals).toMatchObject({ units: 0, value: { amount: 0, state: 'KNOWN' }, coverage: { unitCoverage: null } });
    expect(res.items).toEqual([]);
  });
});
