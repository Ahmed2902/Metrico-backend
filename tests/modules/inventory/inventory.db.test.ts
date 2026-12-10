import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { InventoryService } from '../../../src/modules/inventory/inventory.service.js';
import { InventoryMcpToolExecutor } from '../../../src/modules/mcp/tools/inventory-mcp-tools.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00.000Z');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Inventory', myshopifyDomain: `inv-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const web = await prisma.location.create({ data: { storeId: store.id, shopifyLocationId: `loc-web-${unique}`, name: 'Warehouse', fulfillsOnlineOrders: true } });
  const pos = await prisma.location.create({ data: { storeId: store.id, shopifyLocationId: `loc-pos-${unique}`, name: 'Shop', fulfillsOnlineOrders: false } });
  const closed = await prisma.location.create({ data: { storeId: store.id, shopifyLocationId: `loc-old-${unique}`, name: 'Old', isActive: false, fulfillsOnlineOrders: true } });

  const variant = async (key: string, productTitle: string, tracked: boolean, levels: Array<[{ id: string }, number, number]>, snapshots: Array<[{ id: string }, string, number]> = []) => {
    const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${key}-${unique}`, title: productTitle, status: 'ACTIVE' } });
    const v = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${key}-${unique}`, title: 'Default', sku: `SKU-${key}` } });
    const item = await prisma.inventoryItem.create({ data: { storeId: store.id, variantId: v.id, shopifyInventoryItemId: `ii-${key}-${unique}`, sku: `SKU-${key}`, tracked } });
    for (const [location, available, onHand] of levels) {
      await prisma.inventoryLevelCurrent.create({ data: { inventoryItemId: item.id, locationId: location.id, available, onHand, committed: onHand - available, incoming: 0 } });
    }
    for (const [location, at, available] of snapshots) {
      await prisma.inventorySnapshot.create({ data: { inventoryItemId: item.id, locationId: location.id, available, onHand: available, committed: 0, incoming: 0, reserved: 0, damaged: 0, safetyStock: 0, qualityControl: 0, observedAt: new Date(at), source: 'INITIAL_SYNC' } });
    }
    return { product, variant: v, item };
  };
  // Alpha: stock at both the warehouse and the shop; only the warehouse counts. Bravo: oversold. Charlie: only at the shop.
  const alpha = await variant('A', 'Alpha tee', true, [[web, 8, 10], [pos, 5, 5], [closed, 99, 99]], [[web, '2026-03-08T08:00:00Z', 20], [web, '2026-03-09T08:00:00Z', 8], [pos, '2026-03-08T08:00:00Z', 5]]);
  const bravo = await variant('B', 'Bravo cap', true, [[web, -2, 0]]);
  const charlie = await variant('C', 'Charlie mug', true, [[pos, 9, 9]]);
  const delta = await variant('D', 'Delta gift card', false, [[web, 0, 0]]);
  return { storeId: store.id, web, pos, closed, alpha, bravo, charlie, delta };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.inventorySnapshot.deleteMany({ where: { inventoryItem: { storeId } } });
    await prisma.inventoryLevelCurrent.deleteMany({ where: { inventoryItem: { storeId } } });
    await prisma.inventoryItem.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.location.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

const names = (res: { items: Array<{ product: { title: string } }> }) => res.items.map((i) => i.product.title);

describeDatabase('Inventory with a real database (AHM-196)', () => {
  it('sums only the counted locations across a multi-location store, and leaves untracked stock Unknown', async () => {
    const s = await setup();
    const res = await new InventoryService(undefined, () => NOW).list(s.storeId, {});
    expect(names(res)).toEqual(['Alpha tee', 'Bravo cap', 'Charlie mug', 'Delta gift card']);
    const [alpha, bravo, charlie, delta] = res.items;
    // The inactive location and the shop are not counted: only the warehouse's 8 is.
    expect(alpha!.stock).toMatchObject({ state: 'KNOWN', counted: { available: 8, onHand: 10 }, excluded: { available: 104 }, locationsCounted: 1 });
    expect(alpha!.byLocation.map((l) => [l.name, l.counted])).toEqual([['Old', false], ['Shop', false], ['Warehouse', true]]);
    expect(bravo!.stock).toMatchObject({ state: 'KNOWN', oversold: true, counted: { available: -2 } });
    expect(charlie!.stock).toMatchObject({ state: 'NO_COUNTED_LOCATION', counted: null, excluded: { available: 9 } });
    expect(delta!.stock).toMatchObject({ state: 'UNTRACKED', counted: null });
    expect(res.summary).toMatchObject({ variants: 4, byState: { KNOWN: 2, UNTRACKED: 1, NO_COUNTED_LOCATION: 1 }, known: { variants: 2, available: 6, onHand: 10, oversoldVariants: 1 } });
  });

  it('filters by state, searches by title and SKU, and puts the lowest stock first with Unknown last', async () => {
    const s = await setup();
    const svc = new InventoryService(undefined, () => NOW);
    expect(names(await svc.list(s.storeId, { state: 'KNOWN' }))).toEqual(['Alpha tee', 'Bravo cap']);
    expect(names(await svc.list(s.storeId, { state: 'UNTRACKED' }))).toEqual(['Delta gift card']);
    expect(names(await svc.list(s.storeId, { state: 'NO_COUNTED_LOCATION' }))).toEqual(['Charlie mug']);
    expect(names(await svc.list(s.storeId, { search: 'mug' }))).toEqual(['Charlie mug']);
    expect(names(await svc.list(s.storeId, { search: 'sku-b' }))).toEqual(['Bravo cap']);
    expect(names(await svc.list(s.storeId, { sort: 'available_asc' }))).toEqual(['Bravo cap', 'Alpha tee', 'Charlie mug', 'Delta gift card']);
    expect(names(await svc.list(s.storeId, { sort: 'available_desc' }))).toEqual(['Alpha tee', 'Bravo cap', 'Charlie mug', 'Delta gift card']);
    const paged = await svc.list(s.storeId, { limit: 2, page: 2 });
    expect(names(paged)).toEqual(['Charlie mug', 'Delta gift card']);
    expect(paged.pagination).toEqual({ page: 2, limit: 2, total: 4 });
  });

  it('follows the merchant’s choice of locations, and goes back to Shopify when it is reset', async () => {
    const s = await setup();
    const svc = new InventoryService(undefined, () => NOW);
    await svc.setLocation(s.storeId, s.pos.id, true);
    const withShop = await svc.list(s.storeId, {});
    expect(withShop.items[0]!.stock.counted).toMatchObject({ available: 13 });
    expect(withShop.items[2]!.stock).toMatchObject({ state: 'KNOWN', counted: { available: 9 } });
    expect(withShop.locations.find((l) => l.name === 'Shop')).toMatchObject({ counts: true, source: 'MERCHANT' });
    const reset = await svc.setLocation(s.storeId, s.pos.id, null);
    expect(reset.locations.find((l) => l.name === 'Shop')).toMatchObject({ counts: false, source: 'SHOPIFY' });
    // A location of another store cannot be changed.
    await expect(svc.setLocation(randomUUID(), s.pos.id, true)).rejects.toMatchObject({ code: 'INVENTORY_LOCATION_NOT_FOUND' });
    expect((await prisma.location.findUniqueOrThrow({ where: { id: s.pos.id } })).countsTowardStock).toBeNull();
  });

  it('flags several undecided locations for review instead of guessing', async () => {
    const s = await setup();
    await prisma.location.updateMany({ where: { storeId: s.storeId }, data: { fulfillsOnlineOrders: null } });
    const res = await new InventoryService(undefined, () => NOW).list(s.storeId, {});
    expect(res.summary.locationsNeedingReview).toBe(2);
    expect(res.items[0]!.stock.state).toBe('NO_COUNTED_LOCATION');
    expect(res.locations.filter((l) => l.needsReview).map((l) => l.name).sort()).toEqual(['Shop', 'Warehouse']);
  });

  it('returns one variant with its stock at the end of each store-local day', async () => {
    const s = await setup();
    const detail = await new InventoryService(undefined, () => NOW).detail(s.storeId, s.alpha.variant.id, { days: 5 });
    expect(detail.range).toMatchObject({ from: '2026-03-06', to: '2026-03-10' });
    // Only the warehouse counts: 20 on 8 March, 8 from 9 March; the shop's snapshot is not added in.
    expect(detail.history.days.map((d) => [d.date, d.available])).toEqual([['2026-03-06', null], ['2026-03-07', null], ['2026-03-08', 20], ['2026-03-09', 8], ['2026-03-10', 8]]);
    await expect(new InventoryService(undefined, () => NOW).detail(s.storeId, randomUUID(), {})).rejects.toMatchObject({ code: 'INVENTORY_VARIANT_NOT_FOUND' });
    const untracked = await new InventoryService(undefined, () => NOW).detail(s.storeId, s.delta.variant.id, {});
    expect(untracked.history).toMatchObject({ state: 'UNTRACKED', days: [] });
  });

  it('returns the same numbers through the MCP tool as through the service', async () => {
    const s = await setup();
    const svc = new InventoryService(undefined, () => NOW);
    const mcp = new InventoryMcpToolExecutor(svc);
    expect(await mcp.call(s.storeId, 'metrico_get_inventory', { sort: 'available_asc' })).toEqual(await svc.list(s.storeId, { sort: 'available_asc' }));
    expect(await mcp.call(s.storeId, 'metrico_get_inventory', { variantId: s.alpha.variant.id, days: 5 })).toEqual(await svc.detail(s.storeId, s.alpha.variant.id, { days: 5 }));
    expect(await mcp.call(s.storeId, 'metrico_get_inventory', { view: 'locations' })).toEqual(await svc.locations(s.storeId));
  });
});
