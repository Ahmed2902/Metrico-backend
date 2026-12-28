import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { prisma } from '../../../../src/lib/prisma.js';
import { IntelligenceCommerceReadRepository } from '../../../../src/modules/intelligence/read/intelligence-commerce.read.repository.js';
import { AnalyticsRepository } from '../../../../src/modules/analytics-core/read/meta-analytics.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const day = (daysAgo: number) => new Date(new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10));

describeDatabase('the pace of the stored stock forecast', () => {
  it('adds up the variants of the newest day, and is null when one of them has none or the forecast is old', async () => {
    const unique = randomUUID();
    const store = await prisma.store.create({ data: { shopifyShopId: unique, name: 'Pace', myshopifyDomain: `${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
    const storeId = store.id;
    try {
      const location = await prisma.location.create({ data: { storeId, shopifyLocationId: unique, name: 'Main', isActive: true } });
      const product = await prisma.product.create({ data: { storeId, shopifyProductId: unique, title: 'Shirt', handle: unique, status: 'ACTIVE' } });
      const variants: string[] = [];
      for (const n of [1, 2]) {
        const variant = await prisma.productVariant.create({ data: { storeId, productId: product.id, shopifyVariantId: `${unique}-${n}`, title: `V${n}`, price: 10 } });
        const item = await prisma.inventoryItem.create({ data: { storeId, variantId: variant.id, shopifyInventoryItemId: `${unique}-${n}`, tracked: true } });
        await prisma.inventoryLevelCurrent.create({ data: { inventoryItemId: item.id, locationId: location.id, available: 20, lastReconciledAt: new Date() } });
        variants.push(variant.id);
      }
      const repository = new IntelligenceCommerceReadRepository();
      const read = async () => (await repository.getInventoryEvidenceAggregates(storeId))[0]!;
      const store_ = (variantId: string, daysAgo: number, unitsPerDay: number | null, capturedAt = new Date()) =>
        prisma.inventoryForecastSnapshot.create({ data: { storeId, variantId, date: day(daysAgo), state: 'FORECAST', unitsPerDay, leadTimeDays: 5, safetyBufferDays: 2, capturedAt } });

      expect(await read()).toMatchObject({ available: 40, forecastUnitsPerDay: null });
      await store_(variants[0]!, 6, 9, new Date(Date.now() - 6 * 86_400_000));
      expect(await read()).toMatchObject({ available: 40, forecastUnitsPerDay: null });
      await store_(variants[0]!, 1, 7);
      await store_(variants[0]!, 0, 2.5);
      const second = await store_(variants[1]!, 0, 1.5);
      expect(await read()).toMatchObject({ available: 40, forecastUnitsPerDay: 4 });
      const page = await new AnalyticsRepository().getInventoryPage(storeId, 1, 10);
      expect(page.items.map((i) => Number(i.variant.forecastSnapshots[0]!.unitsPerDay)).sort()).toEqual([1.5, 2.5]);
      await prisma.inventoryForecastSnapshot.update({ where: { id: second.id }, data: { unitsPerDay: null } });
      expect((await read()).forecastUnitsPerDay).toBeNull();
    } finally {
      await prisma.inventoryForecastSnapshot.deleteMany({ where: { storeId } });
      await prisma.inventoryLevelCurrent.deleteMany({ where: { inventoryItem: { storeId } } });
      await prisma.inventoryItem.deleteMany({ where: { storeId } });
      await prisma.productVariant.deleteMany({ where: { storeId } });
      await prisma.product.deleteMany({ where: { storeId } });
      await prisma.location.deleteMany({ where: { storeId } });
      await prisma.store.delete({ where: { id: storeId } });
    }
  }, 30_000);
});
