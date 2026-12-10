import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { DemandService } from '../../../src/modules/inventory/demand.service.js';
import { InventoryMcpToolExecutor } from '../../../src/modules/mcp/tools/inventory-mcp-tools.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
// Tuesday 10 March 2026 in Cairo (UTC+2). The last complete day is 9 March; the 7-day window is 3 to 9 March.
const NOW = new Date('2026-03-10T10:00:00.000Z');
const noCalendar = async () => [];

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Demand', myshopifyDomain: `dem-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const web = await prisma.location.create({ data: { storeId: store.id, shopifyLocationId: `loc-${unique}`, name: 'Warehouse', fulfillsOnlineOrders: true } });
  const product = async (key: string, title: string) => prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${key}-${unique}`, title, status: 'ACTIVE' } });
  const variant = async (key: string, title: string, tracked: boolean, snapshots: Array<[string, number]>) => {
    const p = await product(key, title);
    const v = await prisma.productVariant.create({ data: { storeId: store.id, productId: p.id, shopifyVariantId: `v-${key}-${unique}`, title: 'Default', sku: `SKU-${key}` } });
    const item = await prisma.inventoryItem.create({ data: { storeId: store.id, variantId: v.id, shopifyInventoryItemId: `ii-${key}-${unique}`, tracked } });
    await prisma.inventoryLevelCurrent.create({ data: { inventoryItemId: item.id, locationId: web.id, available: 10, onHand: 10 } });
    for (const [at, available] of snapshots) {
      await prisma.inventorySnapshot.create({ data: { inventoryItemId: item.id, locationId: web.id, available, onHand: available, committed: 0, incoming: 0, reserved: 0, damaged: 0, safetyStock: 0, qualityControl: 0, observedAt: new Date(at), source: 'INITIAL_SYNC' } });
    }
    return { product: p, variant: v, item };
  };
  const order = async (day: string, lines: Array<[{ id: string; productId: string }, number]>, over: Record<string, unknown> = {}) => {
    const o = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: `#${randomUUID().slice(0, 4)}`, shopifyCreatedAt: new Date(`${day}T12:00:00.000Z`), currencyCode: 'EGP', currentTotalAmount: 100, ...over } });
    const items = [];
    for (const [v, quantity] of lines) {
      items.push(await prisma.orderLineItem.create({ data: { orderId: o.id, productId: v.productId, variantId: v.id, shopifyLineItemId: `li-${randomUUID()}`, title: 'Line', quantity, currentQuantity: quantity } }));
    }
    return { order: o, items };
  };
  // Tee: in stock from 1 March, sold out on 6 and 7 March, restocked on 8 March.
  const tee = await variant('T', 'Tee', true, [['2026-03-01T08:00:00Z', 10], ['2026-03-06T08:00:00Z', 0], ['2026-03-08T08:00:00Z', 10]]);
  const gift = await variant('G', 'Gift card', false, []);
  const idle = await variant('I', 'Idle', true, [['2026-03-01T08:00:00Z', 4]]);
  const teeV = { id: tee.variant.id, productId: tee.product.id };
  await order('2026-03-03', [[teeV, 3]]);
  const refused = await order('2026-03-04', [[teeV, 3]]);
  await order('2026-03-06', [[teeV, 2]]); // sold on a day it was out of stock: counted as demand, left out of velocity
  await order('2026-03-09', [[teeV, 5]]);
  await order('2026-03-05', [[teeV, 9]], { isTest: true });
  await order('2026-03-05', [[teeV, 9]], { cancelledAt: new Date('2026-03-05T13:00:00Z') });
  await order('2026-01-20', [[teeV, 4]]); // 90-day window, not the 28-day one
  await order('2026-03-08', [[{ id: gift.variant.id, productId: gift.product.id }, 1]]);
  const refund = await prisma.refund.create({ data: { orderId: refused.order.id, shopifyRefundId: `r-${randomUUID()}`, shopifyCreatedAt: new Date('2026-03-05T10:00:00Z') } as never });
  await prisma.refundLineItem.create({ data: { refundId: refund.id, orderLineItemId: refused.items[0]!.id, quantity: 1, restocked: true } });
  return { storeId: store.id, tee, gift, idle, refusedOrderId: refused.order.id };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.refundLineItem.deleteMany({ where: { orderLineItem: { order: { storeId } } } });
    await prisma.refund.deleteMany({ where: { order: { storeId } } });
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

const service = (calendar: () => Promise<never[]> = noCalendar) => new DemandService(undefined, calendar, () => NOW);

describeDatabase('Demand and velocity with a real database (AHM-197)', () => {
  it('counts demand at order time without cancelled or test orders, and leaves stock-out days out of velocity', async () => {
    const s = await setup();
    const res = await service().list(s.storeId, {});
    expect(res.range).toMatchObject({ from: '2025-12-10', to: '2026-03-09', timezone: 'Africa/Cairo' });
    expect(res.items.map((i) => i.product.title)).toEqual(['Tee', 'Gift card']);
    const tee = res.items[0]!;
    expect(tee.demand['7']).toMatchObject({ days: 7, from: '2026-03-03', to: '2026-03-09', units: 13, refundedUnits: 1 });
    expect(tee.demand['28']!.units).toBe(13);
    expect(tee.demand['90']!.units).toBe(17);
    // Seven days, two of them sold out: 11 units over 5 in-stock days. The 2 units sold on a sold-out day are demand but not velocity.
    expect(tee.velocity['7']).toMatchObject({ state: 'KNOWN', unitsPerDay: 2.2, daysCounted: 5, daysOutOfStock: 2, unitsCounted: 11 });
    expect(tee.velocity['28']).toMatchObject({ daysOutOfStock: 2, daysUnknown: 19, state: 'PARTIAL' });
  });

  it('shows untracked variants with a rate that could not exclude stock-outs, and no demand-free variants unless asked', async () => {
    const s = await setup();
    const res = await service().list(s.storeId, {});
    const gift = res.items.find((i) => i.product.title === 'Gift card')!;
    expect(gift.stock).toMatchObject({ state: 'UNTRACKED', counted: null });
    expect(gift.velocity['7']).toMatchObject({ state: 'STOCK_UNKNOWN', unitsCounted: 1, daysCounted: 7 });
    expect(res.items.some((i) => i.product.title === 'Idle')).toBe(false);
    const all = await service().list(s.storeId, { includeNoDemand: 'true' });
    const idle = all.items.find((i) => i.product.title === 'Idle')!;
    expect(idle.demand['90']!.units).toBe(0);
    expect(idle.velocity['7']).toMatchObject({ unitsPerDay: 0, state: 'KNOWN' });
  });

  it('reports refused units as Unknown without a courier, and as a separate figure with one (both courier modes)', async () => {
    const s = await setup();
    const without = await service().list(s.storeId, {});
    expect(without.courier).toMatchObject({ connected: false, mode: 'NO_COURIER' });
    expect(without.items[0]!.demand['7']).toMatchObject({ units: 13, refusedUnits: null });

    const connection = await prisma.courierConnection.create({ data: { storeId: s.storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    await prisma.courierShipment.create({ data: { storeId: s.storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status: 'RETURNED', linkedOrderId: s.refusedOrderId } });
    const withCourier = await service().list(s.storeId, {});
    expect(withCourier.courier).toMatchObject({ connected: true, mode: 'COURIER_CONNECTED' });
    // The refused 3 units still count as demand.
    expect(withCourier.items[0]!.demand['7']).toMatchObject({ units: 13, refusedUnits: 3 });
    expect(withCourier.items[0]!.velocity['7']!.unitsCounted).toBe(11);
  });

  it('returns one variant with its daily series, attaches the merchant’s calendar, and 404s an unknown one', async () => {
    const s = await setup();
    const svc = service(async () => [{ id: 's1', name: 'Spring sale', startDate: '2026-03-05', endDate: '2026-03-12' }] as never[]);
    const res = await svc.detail(s.storeId, s.tee.variant.id);
    expect(res.item.daily).toHaveLength(90);
    const days = Object.fromEntries(res.item.daily!.map((d) => [d.date, d]));
    expect(days['2026-03-06']).toMatchObject({ units: 2, stock: 'OUT_OF_STOCK', available: 0 });
    expect(days['2026-03-09']).toMatchObject({ units: 5, stock: 'IN_STOCK' });
    expect(days['2026-01-01']).toMatchObject({ stock: 'UNKNOWN', available: null });
    expect(res.seasonality.items).toEqual([{ id: 's1', name: 'Spring sale', startDate: '2026-03-05', endDate: '2026-03-12', expectedEffect: null, timing: 'ACTIVE' }]);
    await expect(svc.detail(s.storeId, randomUUID())).rejects.toMatchObject({ code: 'INVENTORY_VARIANT_NOT_FOUND' });
  });

  it('returns the same numbers through the MCP tool as through the service, and sorts and pages', async () => {
    const s = await setup();
    const svc = service();
    const mcp = new InventoryMcpToolExecutor(undefined, svc);
    expect(await mcp.call(s.storeId, 'metrico_get_inventory', { view: 'demand', sort: 'units90_desc' })).toEqual(await svc.list(s.storeId, { sort: 'units90_desc' }));
    expect(await mcp.call(s.storeId, 'metrico_get_inventory', { view: 'demand', variantId: s.tee.variant.id })).toEqual(await svc.detail(s.storeId, s.tee.variant.id));
    const paged = await svc.list(s.storeId, { limit: 1, page: 2 });
    expect(paged.items.map((i) => i.product.title)).toEqual(['Gift card']);
    expect(paged.pagination).toEqual({ page: 2, limit: 1, total: 2 });
  });
});
