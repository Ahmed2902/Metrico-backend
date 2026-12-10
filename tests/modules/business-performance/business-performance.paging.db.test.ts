import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

describeDatabase('business performance order read at scale (AHM-229 load test)', () => {
  it('returns every order in the window across several pages, once each and oldest first', async () => {
    const unique = randomUUID();
    const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Paging', myshopifyDomain: `paging-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(store.id);
    // More than two pages (2,000 each). Several orders share one second, so the page boundary falls inside a tie.
    const total = 4_300;
    const start = Date.parse('2026-11-01T00:00:00Z');
    await prisma.order.createMany({
      data: Array.from({ length: total }, (_, i) => ({
        storeId: store.id,
        shopifyOrderId: `gid://shopify/Order/${unique}-${i}`,
        name: `#${i}`,
        shopifyCreatedAt: new Date(start + Math.floor(i / 3) * 1_000),
        currencyCode: 'EGP',
        currentTotalAmount: '100',
        displayFinancialStatus: 'PAID' as const,
      })),
    });

    const rows = await new BusinessPerformanceRepository().orders(store.id, new Date(start), new Date(start + 86_400_000));

    expect(rows).toHaveLength(total);
    expect(new Set(rows.map((r) => r.shopifyOrderId)).size).toBe(total);
    for (let i = 1; i < rows.length; i += 1) expect(rows[i]!.shopifyCreatedAt.getTime()).toBeGreaterThanOrEqual(rows[i - 1]!.shopifyCreatedAt.getTime());
    expect(Object.keys(rows[0]!)).not.toContain('id');
  }, 60_000);
});
