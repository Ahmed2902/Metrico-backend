import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { NeedsAttentionRepository } from '../../../src/modules/orders/needs-attention.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-12-16T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('needs attention repository', () => {
  it('counts only open, unfulfilled, non-test orders older than the threshold, oldest first', async () => {
    const unique = randomUUID();
    const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'N', myshopifyDomain: `n-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(store.id);
    const order = (name: string, ageHours: number, extra: Record<string, unknown> = {}) =>
      prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: hoursAgo(ageHours), currencyCode: 'EGP', displayFulfillmentStatus: 'UNFULFILLED', displayFinancialStatus: 'PAID', ...extra } });
    await order('#1', 50);
    await order('#2', 30);
    await order('#3', 5); // too recent
    await order('#4', 60, { displayFulfillmentStatus: 'FULFILLED' });
    await order('#5', 60, { cancelledAt: hoursAgo(10) });
    await order('#6', 60, { isTest: true });
    await order('#7', 60, { displayFinancialStatus: 'REFUNDED' });
    await order('#8', 40, { displayFulfillmentStatus: null });
    const out = await new NeedsAttentionRepository().unfulfilled(store.id, hoursAgo(24), NOW);
    expect(out.total).toBe(3);
    expect(out.orders.map((o) => o.name)).toEqual(['#1', '#8', '#2']);
    expect(Math.round(out.orders[0]!.hoursOpen)).toBe(50);
  });
});
