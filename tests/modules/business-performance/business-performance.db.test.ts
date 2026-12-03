import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { BusinessPerformanceService } from '../../../src/modules/business-performance/business-performance.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

async function createStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${unique}`,
      name: 'Business performance test store',
      myshopifyDomain: `bp-${unique}.myshopify.com`,
      currencyCode: 'EGP',
      ianaTimezone: 'Africa/Cairo',
    },
    select: { id: true },
  });
  storeIds.push(store.id);
  return store;
}

function order(storeId: string, n: number, over: Record<string, unknown> = {}) {
  return {
    storeId,
    shopifyOrderId: `gid://shopify/Order/${randomUUID()}-${n}`,
    name: `#${n}`,
    shopifyCreatedAt: new Date('2026-12-01T22:30:00.000Z'),
    currencyCode: 'EGP',
    currentTotalAmount: '1000',
    displayFinancialStatus: 'PAID',
    ...over,
  };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('BusinessPerformanceService with a real database', () => {
  const flags = (enabled: boolean) => ({ isEnabled: async () => enabled });
  const now = () => new Date('2026-12-02T10:00:00Z');

  it('returns canonical facts for the store only, in store-local days', async () => {
    const mine = await createStore();
    const other = await createStore();
    await prisma.order.createMany({
      data: [
        order(mine.id, 1),
        order(mine.id, 2, { displayFinancialStatus: 'PENDING', currentTotalAmount: '500' }),
        order(mine.id, 3, { isTest: true }),
        order(other.id, 4),
      ],
    });
    const service = new BusinessPerformanceService(
      new BusinessPerformanceRepository(),
      flags(true),
      now,
    );

    const out = await service.read(mine.id, { from: '2026-12-01', to: '2026-12-02', days: 30 });

    expect(out.orders).toMatchObject({ total: 3, demandEligible: 2, excludedTest: 1 });
    expect(out.revenue.expected.amount).toBe(1500);
    expect(out.series.cohort.map((b) => b.date)).toEqual(['2026-12-02']);
  });

  it('is off by default and does not read orders', async () => {
    const store = await createStore();
    const service = new BusinessPerformanceService(
      new BusinessPerformanceRepository(),
      flags(false),
      now,
    );
    await expect(service.read(store.id, { days: 30 })).rejects.toMatchObject({ statusCode: 404 });
  });
});
