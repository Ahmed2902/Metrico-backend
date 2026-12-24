import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ShopifyCatalogRepository } from '../../../src/modules/shopify/catalog/shopify-catalog.repository.js';
import type { ShopifyVariant } from '../../../src/modules/shopify/shopify.schema.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const stores: string[] = [];
const T1 = '2026-03-01T10:00:00.000Z';
const T2 = '2026-03-02T10:00:00.000Z';
const T3 = '2026-03-03T10:00:00.000Z';

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Prices', myshopifyDomain: `price-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  stores.push(store.id);
  const productId = `gid://shopify/Product/${unique}`;
  await prisma.product.create({ data: { storeId: store.id, shopifyProductId: productId, title: 'Tee', status: 'ACTIVE' } });
  const variant = (key: string | number, price: string | null, updatedAt: string | null = T1): ShopifyVariant => ({
    id: `gid://shopify/ProductVariant/${unique}-${key}`, title: 'Default', displayName: null, sku: null, barcode: null, price, compareAtPrice: null, position: 1,
    availableForSale: true, inventoryQuantity: 1, inventoryPolicy: 'DENY', createdAt: T1, updatedAt, selectedOptions: [{ name: 'Title', value: 'Default' }], product: { id: productId },
    inventoryItem: { id: `gid://shopify/InventoryItem/${unique}-${key}`, sku: null, tracked: true, requiresShipping: true, unitCost: null, createdAt: T1, updatedAt: T1 },
  }) as ShopifyVariant;
  const repository = new ShopifyCatalogRepository();
  const save = async (...variants: ShopifyVariant[]) => expect(await repository.persistVariants(store.id, variants)).toBe(true);
  const changes = async () => (await prisma.variantPriceChange.findMany({ where: { storeId: store.id }, orderBy: [{ changedAt: 'asc' }, { newPrice: 'asc' }] })).map((c) => [Number(c.oldPrice), Number(c.newPrice), c.changedAt.toISOString(), c.currency]);
  const stored = (v: ShopifyVariant) => prisma.productVariant.findFirstOrThrow({ where: { storeId: store.id, shopifyVariantId: v.id } });
  const remove = (v: ShopifyVariant) => prisma.productVariant.updateMany({ where: { storeId: store.id, shopifyVariantId: v.id }, data: { deletedAt: new Date() } });
  return { storeId: store.id, variant, save, changes, stored, remove };
}

afterEach(async () => {
  for (const storeId of stores.splice(0)) {
    await prisma.inventoryItem.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Variant price changes recorded by the database', () => {
  it('starts recording at the first variant and does not count first sight as a change', async () => {
    const s = await setup();
    expect(await prisma.variantPriceRecording.findUnique({ where: { storeId: s.storeId } })).toBeNull();
    const before = Date.now();
    await s.save(s.variant(1, '100'));
    const started = await prisma.variantPriceRecording.findUniqueOrThrow({ where: { storeId: s.storeId } });
    expect(Math.abs(started.startedAt.getTime() - before)).toBeLessThan(60_000);
    await s.save(s.variant(2, '100'));
    expect(await prisma.variantPriceRecording.findUniqueOrThrow({ where: { storeId: s.storeId } })).toEqual(started);
    expect(await s.changes()).toEqual([]);
  });

  it('records a changed price once, dated by Shopify, and nothing for the same number written differently or a replay', async () => {
    const s = await setup();
    await s.save(s.variant(1, '100'));
    await s.save(s.variant(1, '120.5', T2));
    await s.save(s.variant(1, '120.50', T2));
    await s.save(s.variant(1, '120.500000', T3));
    expect(await s.changes()).toEqual([[100, 120.5, T2, 'EGP']]);
  });

  it('syncs several hundred variants and records exactly the changed ones; an unchanged sync records nothing', async () => {
    const s = await setup();
    const page = (price: (i: number) => string, at: string) => Array.from({ length: 250 }, (_, i) => s.variant(i, price(i), at));
    await s.save(...page(() => '100', T1));
    await s.save(...page(() => '100.00', T2));
    expect(await s.changes()).toEqual([]);
    await s.save(...page((i) => (i % 10 === 0 ? String(200 + i) : '100'), T3));
    const changes = await s.changes();
    expect(changes).toHaveLength(25);
    expect(changes.map((c) => c[1])).toEqual(Array.from({ length: 25 }, (_, i) => 200 + i * 10));
    expect(changes.every((c) => c[0] === 100 && c[2] === T3)).toBe(true);
  }, 60_000);

  it('does not let an older Shopify update overwrite a newer price, or record it', async () => {
    const s = await setup();
    await s.save(s.variant(1, '100', T1));
    await s.save(s.variant(1, '120', T3));
    await s.save(s.variant(1, '110', T2));
    const row = await s.stored(s.variant(1, null));
    expect(Number(row.price)).toBe(120);
    expect(row.shopifyUpdatedAt?.toISOString()).toBe(T3);
    expect(await s.changes()).toEqual([[100, 120, T3, 'EGP']]);
  });

  it('does not count a price that was or becomes unknown, and accepts rows without an update time', async () => {
    const s = await setup();
    await s.save(s.variant(1, null));
    await s.save(s.variant(1, '100', T2));
    expect(await s.changes()).toEqual([]);
    await s.save(s.variant(2, '100', null));
    await s.save(s.variant(2, '90', null));
    const [change] = await s.changes();
    expect(change!.slice(0, 2)).toEqual([100, 90]);
    expect(Math.abs(Date.parse(change![2] as string) - Date.now())).toBeLessThan(60_000);
  });

  it('never dates a change in the future', async () => {
    const s = await setup();
    await s.save(s.variant(1, '100'));
    await s.save(s.variant(1, '90', '2099-01-01T00:00:00.000Z'));
    expect(Date.parse((await s.changes())[0]![2] as string)).toBeLessThan(Date.now() + 60_000);
  });

  it('restores a deleted variant from the same, an older or a newer update, without a price change', async () => {
    const s = await setup();
    for (const [key, at, price] of [['same', T2, 80], ['older', T1, 100], ['newer', T3, 80]] as const) {
      await s.save(s.variant(key, '100', T2));
      await s.remove(s.variant(key, null));
      await s.save(s.variant(key, '80', at));
      const row = await s.stored(s.variant(key, null));
      expect(row.deletedAt, key).toBeNull();
      // An older read brings the variant back but keeps the newer price.
      expect(Number(row.price), key).toBe(price);
    }
    expect(await s.changes()).toEqual([]);
  });

  it('records one chain when two syncs write the same variant at once', async () => {
    const s = await setup();
    await s.save(s.variant(1, '100', T1));
    await Promise.all([s.save(s.variant(1, '110', T2)), s.save(s.variant(1, '120', T3))]);
    expect(Number((await s.stored(s.variant(1, null))).price)).toBe(120);
    const changes = await s.changes();
    expect(changes.at(-1)!.slice(1, 3)).toEqual([120, T3]);
    // Either both were applied in order, or the older one arrived last and was ignored.
    expect(changes[0]![0]).toBe(100);
    for (let i = 1; i < changes.length; i += 1) expect(changes[i]![0]).toBe(changes[i - 1]![1]);
  });

  it('keeps each store to its own history and removes it with the variant', async () => {
    const [a, b] = [await setup(), await setup()];
    await a.save(a.variant(1, '100'));
    await a.save(a.variant(1, '120', T2));
    await b.save(b.variant(1, '100'));
    expect(await b.changes()).toEqual([]);
    await prisma.inventoryItem.deleteMany({ where: { storeId: a.storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId: a.storeId } });
    expect(await a.changes()).toEqual([]);
  });
});
