import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { inventoryPlanningService } from '../../../src/modules/intelligence/index.js';
import { DemandService } from '../../../src/modules/inventory/demand.service.js';
import { ForecastService } from '../../../src/modules/inventory/forecast.service.js';
import { PlanningService } from '../../../src/modules/inventory/planning.service.js';
import { InventoryMcpToolExecutor } from '../../../src/modules/mcp/tools/inventory-mcp-tools.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
// Tuesday 10 March 2026 in Cairo (UTC+2): the last complete day is 9 March; the 28-day window is 10 February to 9 March.
const NOW = new Date('2026-03-10T10:00:00.000Z');
const NEXT_DAY = new Date('2026-03-11T10:00:00.000Z');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Forecast', myshopifyDomain: `fc-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const web = await prisma.location.create({ data: { storeId: store.id, shopifyLocationId: `loc-${unique}`, name: 'Warehouse', fulfillsOnlineOrders: true } });
  const variant = async (key: string, tracked: boolean, level: { available: number; incoming?: number }, snapshots: Array<[string, number]>) => {
    const p = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${key}-${unique}`, title: `Product ${key}`, status: 'ACTIVE' } });
    const v = await prisma.productVariant.create({ data: { storeId: store.id, productId: p.id, shopifyVariantId: `v-${key}-${unique}`, title: 'Default', sku: `SKU-${key}` } });
    const item = await prisma.inventoryItem.create({ data: { storeId: store.id, variantId: v.id, shopifyInventoryItemId: `ii-${key}-${unique}`, tracked } });
    await prisma.inventoryLevelCurrent.create({ data: { inventoryItemId: item.id, locationId: web.id, available: level.available, onHand: level.available, incoming: level.incoming ?? 0 } });
    for (const [at, available] of snapshots) {
      await prisma.inventorySnapshot.create({ data: { inventoryItemId: item.id, locationId: web.id, available, onHand: available, committed: 0, incoming: 0, reserved: 0, damaged: 0, safetyStock: 0, qualityControl: 0, observedAt: new Date(at), source: 'INITIAL_SYNC' } });
    }
    return { product: p, variant: v };
  };
  const sell = async (v: { id: string; productId: string }, day: string, quantity: number) => {
    const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: `#${randomUUID().slice(0, 4)}`, shopifyCreatedAt: new Date(`${day}T12:00:00.000Z`), currencyCode: 'EGP', currentTotalAmount: 100 } });
    await prisma.orderLineItem.create({ data: { orderId: o.id, productId: v.productId, variantId: v.id, shopifyLineItemId: `li-${randomUUID()}`, title: 'Line', quantity, currentQuantity: quantity } });
  };
  // Fast: 2 units on every one of the 28 days, always in stock, 60 available now, 30 incoming.
  const fast = await variant('F', true, { available: 60, incoming: 30 }, [['2026-02-01T08:00:00Z', 100]]);
  for (let i = 0; i < 28; i += 1) await sell(fast.variant, new Date(Date.UTC(2026, 1, 10 + i)).toISOString().slice(0, 10), 2);
  // Gift card: sells, but Shopify does not track its stock.
  const gift = await variant('G', false, { available: 0 }, []);
  await sell(gift.variant, '2026-03-08', 3);
  // Newcomer: out of stock until 3 March, so only 7 days it could be bought.
  const fresh = await variant('N', true, { available: 8 }, [['2026-02-01T08:00:00Z', 0], ['2026-03-03T08:00:00Z', 8]]);
  for (let i = 0; i < 7; i += 1) await sell(fresh.variant, new Date(Date.UTC(2026, 2, 3 + i)).toISOString().slice(0, 10), 1);
  // Idle: stock, but no sales in 90 days.
  const idle = await variant('I', true, { available: 40 }, [['2026-02-01T08:00:00Z', 40]]);
  return { storeId: store.id, fast, gift, fresh, idle };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.inventoryForecastSnapshot.deleteMany({ where: { storeId } });
    await prisma.inventoryPlanningOverride.deleteMany({ where: { storeId } });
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

const planning = new PlanningService();
const forecast = (now = NOW) => new ForecastService(new DemandService(undefined, async () => [], () => now), planning);

describeDatabase('Stock-out and reorder forecast with a real database (AHM-199)', () => {
  it('forecasts the fast seller from real orders and stock, and gives every other variant its reason', async () => {
    const s = await setup();
    const res = await forecast().list(s.storeId, {});
    expect(res.asOf).toMatchObject({ date: '2026-03-10', demandWindow: { from: '2026-02-10', to: '2026-03-09', days: 28 } });
    const byTitle = new Map(res.items.map((i) => [i.product.title, i.forecast]));

    const fast = byTitle.get('Product F')!;
    expect(fast).toMatchObject({ state: 'FORECAST', unitsPerDay: 2, daysOfCover: 30, stockOutDate: '2026-04-09', reorderPoint: 42, stock: { available: 60, incoming: 30, position: 90 }, daysOfCoverWithIncoming: 45, status: 'OK' });
    expect(fast.planning).toMatchObject({ leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: false });
    expect(fast.confidence?.level).toBe('MEDIUM'); // the lead time is a Metrico starting value
    expect(fast.daysUntilReorder).toBe(24); // (90 - 42) / 2
    expect(fast.reorderDate).toBe('2026-04-03');

    expect(byTitle.get('Product G')).toMatchObject({ state: 'NO_FORECAST', daysOfCover: null, reorderPoint: null });
    expect(byTitle.get('Product G')!.reason).toMatch(/does not track/);
    expect(byTitle.get('Product N')).toMatchObject({ state: 'NOT_ENOUGH_HISTORY', daysOfCover: null });
    expect(byTitle.get('Product N')!.reason).toMatch(/^Not enough history/);
    expect(byTitle.has('Product I')).toBe(false); // no sales in 90 days: left out unless asked for
    expect(res.counts.byState).toMatchObject({ FORECAST: 1, NO_FORECAST: 1, NOT_ENOUGH_HISTORY: 1 });

    const all = await forecast().list(s.storeId, { includeNoDemand: 'true' });
    expect(all.items.find((i) => i.product.title === 'Product I')!.forecast).toMatchObject({ state: 'NO_DEMAND', daysOfCover: null, stockOutDate: null, unitsPerDay: 0 });
    // The urgent come first: forecasts, then the ones without one.
    expect(res.items[0]!.product.title).toBe('Product F');
    expect((await forecast().list(s.storeId, { status: 'NO_FORECAST' })).items.map((i) => i.product.title)).toEqual(['Product G']);
    expect((await forecast().list(s.storeId, { search: 'product f' })).items).toHaveLength(1);
  });

  it('follows the lead time the merchant sets, per variant', async () => {
    const s = await setup();
    await inventoryPlanningService.update(s.storeId, { inventoryRestockLeadTimeDays: 14, inventoryLowStockThreshold: 5, inventorySafetyBufferDays: 7, inventoryDefaultSupplier: 'Acme' }, 'u');
    const confirmed = (await forecast().detail(s.storeId, s.fast.variant.id)).item;
    expect(confirmed.forecast.planning.merchantConfirmed).toBe(true);
    expect(confirmed.forecast.confidence?.level).toBe('HIGH');
    expect(confirmed.supplier).toBe('Acme');

    await planning.setOverride(s.storeId, 'u', { variantId: s.fast.variant.id, leadTimeDays: 60, supplierName: 'Slow Co' });
    const slow = (await forecast().detail(s.storeId, s.fast.variant.id)).item;
    expect(slow.forecast).toMatchObject({ reorderPoint: 134, status: 'REORDER_NOW', reorderDate: '2026-03-10', stockOutBeforeRestock: true }); // ceil(2 * (60 + 7)) = 134; position 90
    expect(slow.supplier).toBe('Slow Co');
    expect(slow.planningSources).toMatchObject({ leadTimeDays: 'VARIANT', safetyBufferDays: 'STORE' });
  });

  it('stores one forecast per variant per day and shows the trend', async () => {
    const s = await setup();
    const first = await forecast().capture(s.storeId);
    expect(first).toEqual({ date: '2026-03-10', stored: 3 });
    expect(await forecast().capture(s.storeId)).toEqual({ date: '2026-03-10', stored: 3 }); // the same day is replaced, not doubled
    expect(await prisma.inventoryForecastSnapshot.count({ where: { storeId: s.storeId } })).toBe(3);

    await prisma.inventoryLevelCurrent.updateMany({ where: { inventoryItem: { variantId: s.fast.variant.id } }, data: { available: 50 } });
    await forecast(NEXT_DAY).capture(s.storeId);
    const detail = await forecast(NEXT_DAY).detail(s.storeId, s.fast.variant.id);
    expect(detail.history.days.map((d) => d.date)).toEqual(['2026-03-11', '2026-03-10']);
    expect(detail.history.days[1]).toMatchObject({ state: 'FORECAST', status: 'OK', available: 60, incoming: 30, unitsPerDay: 2, daysOfCover: 30, reorderPoint: 42, stockOutDate: '2026-04-09', leadTimeDays: 14, safetyBufferDays: 7, confidence: 'MEDIUM' });
    // The window moved a day: the 10 February sales left it, so 54 units over 28 days.
    expect(detail.history.days[0]).toMatchObject({ available: 50, unitsPerDay: 1.9286, daysOfCover: 25.9 });
    expect((await forecast().list(s.storeId, {})).stored).toMatchObject({ date: '2026-03-11' });
    const gift = await forecast(NEXT_DAY).detail(s.storeId, s.gift.variant.id);
    expect(gift.history.days[0]).toMatchObject({ state: 'NO_FORECAST', status: null, daysOfCover: null, reorderPoint: null, confidence: null });
  });

  it('refuses a variant from another store, and the inventory tool returns the same numbers as the service', async () => {
    const a = await setup();
    const b = await setup();
    await expect(forecast().detail(b.storeId, a.fast.variant.id)).rejects.toMatchObject({ statusCode: 404 });
    const tool = new InventoryMcpToolExecutor(undefined, undefined, undefined, forecast());
    expect(await tool.call(a.storeId, 'metrico_get_inventory', { view: 'forecast', status: 'NO_FORECAST' })).toEqual(await forecast().list(a.storeId, { status: 'NO_FORECAST' }));
    expect(await tool.call(a.storeId, 'metrico_get_inventory', { view: 'forecast', variantId: a.fast.variant.id })).toEqual(await forecast().detail(a.storeId, a.fast.variant.id));
    await expect(tool.call(a.storeId, 'metrico_get_inventory', { view: 'forecast', status: 'SOON' })).rejects.toThrow();
  });
});
