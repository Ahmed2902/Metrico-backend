import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { DataQualityRepository } from '../../../src/modules/data-quality/data-quality.repository.js';
import { DataQualityService } from '../../../src/modules/data-quality/data-quality.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const fxIds: string[] = [];
const NOW = new Date('2026-03-10T10:00:00Z');

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.advertisingAccount.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
  await prisma.fxRate.deleteMany({ where: { id: { in: fxIds.splice(0) } } });
});

describeDatabase('data quality with a real database (AHM-220)', () => {
  it('an ad account currency with no recent rate is reported, and a stored rate clears it', async () => {
    const unique = randomUUID();
    const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'DQ', myshopifyDomain: `dq-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(store.id);
    const account = (currency: string, entity: string) =>
      prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'META', providerEntityId: entity, name: entity, currency } });
    await account('USD', 'a1');
    await account('EGP', 'a2');
    const repository = new DataQualityRepository();
    expect(await repository.currenciesWithoutRate(store.id, 'EGP', NOW)).toEqual(['USD']);

    const rate = await prisma.fxRate.create({ data: { source: `test-${unique}`, base: 'USD', quote: 'EGP', rateDate: new Date('2026-03-09'), rate: '48.5' } });
    fxIds.push(rate.id);
    expect(await repository.currenciesWithoutRate(store.id, 'EGP', NOW)).toEqual([]);
  });

  it('a real store with nothing connected reads without error and reports the courier item', async () => {
    const unique = randomUUID();
    const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'DQ2', myshopifyDomain: `dq2-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(store.id);
    const out = await new DataQualityService(undefined, () => NOW).read(store.id);
    expect(out.courierMode).toBe('none');
    expect(out.items.map((i) => i.code)).toContain('DELIVERY_NEEDS_COURIER');
    expect(out.areas).toHaveLength(8);
  });
});
