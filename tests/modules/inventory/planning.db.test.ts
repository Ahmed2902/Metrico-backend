import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { inventoryPlanningService } from '../../../src/modules/intelligence/index.js';
import { PlanningService } from '../../../src/modules/inventory/planning.service.js';
import { BrainMcpReads } from '../../../src/modules/mcp/tools/brain-mcp-tools.js';
import { InventoryMcpToolExecutor } from '../../../src/modules/mcp/tools/inventory-mcp-tools.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

async function setup() {
  const unique = randomUUID();
  const mk = async (tag: string) => {
    const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${tag}${unique}`, name: `Plan ${tag}`, myshopifyDomain: `plan-${tag}-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(store.id);
    const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${tag}-${unique}`, title: 'Tee', status: 'ACTIVE' } });
    const v1 = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v1-${tag}-${unique}`, title: 'Small' } });
    const v2 = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v2-${tag}-${unique}`, title: 'Large' } });
    return { storeId: store.id, product, v1, v2 };
  };
  return { a: await mk('a'), b: await mk('b') };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.inventoryPlanningOverride.deleteMany({ where: { storeId } });
    await prisma.inventoryPlanningHistory.deleteMany({ where: { storeId } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

const service = new PlanningService();

describeDatabase('Lead time and safety buffer with a real database (AHM-198)', () => {
  it('starts from Metrico values and says they are not the merchant’s until they save their own', async () => {
    const { a } = await setup();
    const before = await service.settings(a.storeId);
    expect(before.defaults).toMatchObject({ leadTimeDays: 14, safetyBufferDays: 7, supplierName: null, merchantConfirmed: false });
    expect((await service.resolve(a.storeId, a.v1.id)).planning.leadTimeDays).toMatchObject({ value: 14, source: 'STORE', merchantConfirmed: false });
    expect((await service.brainSection(a.storeId)).note).toMatch(/starting values/);

    // The existing store settings route is the one store of truth for defaults.
    const saved = await inventoryPlanningService.update(a.storeId, { inventoryRestockLeadTimeDays: 21, inventoryLowStockThreshold: 5, inventorySafetyBufferDays: 10, inventoryDefaultSupplier: 'Acme' }, 'user-1');
    expect(saved).toMatchObject({ inventoryRestockLeadTimeDays: 21, inventorySafetyBufferDays: 10, inventoryDefaultSupplier: 'Acme' });
    const after = await service.resolve(a.storeId, a.v1.id);
    expect(after.planning).toMatchObject({ leadTimeDays: { value: 21, source: 'STORE', merchantConfirmed: true }, safetyBufferDays: { value: 10 }, supplierName: { value: 'Acme' }, coverDays: 31 });
    expect((await service.brainSection(a.storeId)).note).toBeNull();

    // A save that leaves out the new fields keeps them.
    await inventoryPlanningService.update(a.storeId, { inventoryRestockLeadTimeDays: 25, inventoryLowStockThreshold: 6 }, 'user-1');
    expect(await service.settings(a.storeId)).toMatchObject({ defaults: { leadTimeDays: 25, safetyBufferDays: 10, supplierName: 'Acme' } });
    // Null clears the supplier.
    await inventoryPlanningService.update(a.storeId, { inventoryRestockLeadTimeDays: 25, inventoryLowStockThreshold: 6, inventoryDefaultSupplier: null }, 'user-1');
    expect((await service.settings(a.storeId)).defaults.supplierName).toBeNull();
    expect((await service.history(a.storeId, { limit: 25, page: 1 })).items.filter((h) => h.scope === 'STORE')).toHaveLength(3);
  });

  it('resolves variant over product over store, field by field', async () => {
    const { a } = await setup();
    await inventoryPlanningService.update(a.storeId, { inventoryRestockLeadTimeDays: 14, inventoryLowStockThreshold: 5, inventorySafetyBufferDays: 7, inventoryDefaultSupplier: 'Store Co' }, 'u');
    await service.setOverride(a.storeId, 'u', { productId: a.product.id, leadTimeDays: 30, supplierName: 'Product Co' });
    await service.setOverride(a.storeId, 'u', { variantId: a.v2.id, leadTimeDays: 45 });

    const small = (await service.resolve(a.storeId, a.v1.id)).planning;
    expect(small.leadTimeDays).toMatchObject({ value: 30, source: 'PRODUCT' });
    expect(small.supplierName).toMatchObject({ value: 'Product Co', source: 'PRODUCT' });
    expect(small.safetyBufferDays).toMatchObject({ value: 7, source: 'STORE' });
    const large = (await service.resolve(a.storeId, a.v2.id)).planning;
    expect(large.leadTimeDays).toMatchObject({ value: 45, source: 'VARIANT' });
    expect(large.supplierName).toMatchObject({ value: 'Product Co', source: 'PRODUCT' });

    // The forecast reads many at once, the same answer.
    const many = await service.resolveMany(a.storeId, [{ variantId: a.v1.id, productId: a.product.id }, { variantId: a.v2.id, productId: a.product.id }]);
    expect(many.get(a.v1.id)).toEqual(small);
    expect(many.get(a.v2.id)).toEqual(large);
  });

  it('changes one field at a time, removes an override that has nothing left, and keeps history', async () => {
    const { a } = await setup();
    const first = await service.setOverride(a.storeId, 'user-1', { variantId: a.v1.id, leadTimeDays: 20, safetyBufferDays: 3 });
    expect(first).toMatchObject({ scope: 'VARIANT', changed: true, cleared: false, override: { leadTimeDays: 20, safetyBufferDays: 3, supplierName: null } });
    expect((await service.setOverride(a.storeId, 'user-1', { variantId: a.v1.id, leadTimeDays: 20 })).changed).toBe(false);
    await service.setOverride(a.storeId, 'user-2', { variantId: a.v1.id, leadTimeDays: null });
    expect(await prisma.inventoryPlanningOverride.count({ where: { storeId: a.storeId } })).toBe(1);
    const cleared = await service.setOverride(a.storeId, 'user-2', { variantId: a.v1.id, safetyBufferDays: null });
    expect(cleared).toMatchObject({ cleared: true, override: null });
    expect(await prisma.inventoryPlanningOverride.count({ where: { storeId: a.storeId } })).toBe(0);
    expect((await service.resolve(a.storeId, a.v1.id)).planning.leadTimeDays.source).toBe('STORE');

    const history = await service.history(a.storeId, { limit: 25, page: 1 });
    expect(history.total).toBe(3);
    expect(history.items.map((h) => h.changedByUserId)).toEqual(['user-2', 'user-2', 'user-1']);
    expect(history.items[2]).toMatchObject({ scope: 'VARIANT', variantId: a.v1.id, before: null, after: { leadTimeDays: 20, safetyBufferDays: 3, supplierName: null } });
    expect(history.items[0]).toMatchObject({ before: { leadTimeDays: null, safetyBufferDays: 3, supplierName: null }, after: null });
    expect((await service.history(a.storeId, { limit: 2, page: 2 })).items).toHaveLength(1);
  });

  it('removes an override by id, never touches another store, and refuses a product or variant that is not this store’s', async () => {
    const { a, b } = await setup();
    await service.setOverride(a.storeId, 'u', { productId: a.product.id, leadTimeDays: 9 });
    const id = (await service.settings(a.storeId)).overrides[0]!.id;
    await expect(service.removeOverride(b.storeId, 'u', id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setOverride(b.storeId, 'u', { variantId: a.v1.id, leadTimeDays: 1 })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setOverride(b.storeId, 'u', { productId: a.product.id, leadTimeDays: 1 })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.resolve(b.storeId, a.v1.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setOverride(a.storeId, 'u', { variantId: a.v1.id })).rejects.toMatchObject({ statusCode: 400 });
    expect(await service.removeOverride(a.storeId, 'u', id)).toEqual({ removed: true });
    expect((await service.settings(a.storeId)).overrides).toEqual([]);
    expect(await prisma.inventoryPlanningHistory.count({ where: { storeId: a.storeId } })).toBe(2);
  });

  it('rejects an override that points at both a product and a variant, or at neither, at the database', async () => {
    const { a } = await setup();
    await expect(prisma.inventoryPlanningOverride.create({ data: { storeId: a.storeId, productId: a.product.id, variantId: a.v1.id, leadTimeDays: 1 } })).rejects.toThrow();
    await expect(prisma.inventoryPlanningOverride.create({ data: { storeId: a.storeId, leadTimeDays: 1 } })).rejects.toThrow();
    await expect(prisma.inventoryPlanningOverride.create({ data: { storeId: a.storeId, variantId: a.v1.id, leadTimeDays: 400 } })).rejects.toThrow();
  });

  it('puts the lead times in the Brain context and the inventory tool, from the same service', async () => {
    const { a } = await setup();
    await inventoryPlanningService.update(a.storeId, { inventoryRestockLeadTimeDays: 21, inventoryLowStockThreshold: 5, inventorySafetyBufferDays: 10, inventoryDefaultSupplier: 'Acme' }, 'u');
    await service.setOverride(a.storeId, 'u', { variantId: a.v2.id, leadTimeDays: 60, supplierName: 'Slow Co' });
    const brain = await new BrainMcpReads(undefined, undefined, service).context(a.storeId);
    expect(brain.inventoryPlanning).toMatchObject({ leadTimeDays: 21, safetyBufferDays: 10, defaultSupplier: 'Acme', merchantConfirmed: true, note: null });
    expect(brain.inventoryPlanning.overrides).toEqual([expect.objectContaining({ scope: 'VARIANT', product: 'Tee', variant: 'Large', leadTimeDays: 60, supplier: 'Slow Co' })]);

    const tool = new InventoryMcpToolExecutor(undefined, undefined, service);
    expect(await tool.call(a.storeId, 'metrico_get_inventory', { view: 'planning' })).toEqual(await service.settings(a.storeId));
    expect(await tool.call(a.storeId, 'metrico_get_inventory', { view: 'planning', variantId: a.v2.id })).toMatchObject({ planning: { leadTimeDays: { value: 60, source: 'VARIANT' } } });
  });
});
