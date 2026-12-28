import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { livePrisma } from '../../../src/lib/prisma.js';
import { demoCatalogRepository } from '../../../src/modules/demo/demo.repository.js';

// Which demos are filled before anyone asks. The order comes from the database, so it is read from a real one.
describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('the demos that are prepared', () => {
  const ids = [randomUUID(), randomUUID(), randomUUID()] as const;
  const [opened, newest, empty] = ids;
  afterAll(async () => {
    const ours = { storeId: { in: [...ids] } };
    await livePrisma.productVariant.deleteMany({ where: ours });
    await livePrisma.product.deleteMany({ where: ours });
    await livePrisma.store.deleteMany({ where: { id: { in: [...ids] } } });
    await livePrisma.$disconnect();
  });

  it('are those opened last, then the newest stores, and only stores with products', async () => {
    const future = new Date('2099-01-01T00:00:00Z');
    for (const id of ids)
      await livePrisma.store.create({
        data: { id, name: id, shopifyShopId: id, myshopifyDomain: `${id}.myshopify.com`, currencyCode: 'USD', ianaTimezone: 'UTC', createdAt: new Date(id === newest ? '2099-01-02T00:00:00Z' : '2000-01-01T00:00:00Z') },
      });
    for (const id of [opened, newest]) {
      const product = await livePrisma.product.create({ data: { storeId: id, shopifyProductId: `gid://shopify/Product/${id}`, title: 'P', handle: id, status: 'ACTIVE' } });
      await livePrisma.productVariant.create({ data: { storeId: id, productId: product.id, shopifyVariantId: `gid://shopify/ProductVariant/${id}`, title: 'V', price: 1 } });
    }
    await demoCatalogRepository.opened(opened, future);
    // Within the hour nothing is written again.
    await demoCatalogRepository.opened(opened, new Date(future.getTime() + 60_000));
    expect((await livePrisma.store.findUniqueOrThrow({ where: { id: opened } })).demoOpenedAt).toEqual(future);

    const likely = (await demoCatalogRepository.likelyToOpen(1000)).map((s) => s.id);
    expect(likely[0]).toBe(opened);
    expect(likely).toContain(newest);
    expect(likely).not.toContain(empty);
    const neverOpened = await livePrisma.store.findMany({ where: { id: { in: likely }, demoOpenedAt: null }, select: { id: true } });
    expect(likely.filter((id) => neverOpened.some((s) => s.id === id))[0]).toBe(newest);
  });
});
