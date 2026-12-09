import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CustomersRepository } from '../../../src/modules/customers/customers.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderAttributionEvidence.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('the campaign each order was credited to (AHM-261)', () => {
  it('reads the winning touch’s campaign for a paid, attributed order, and nothing for organic, direct or superseded evidence', async () => {
    const unique = randomUUID();
    const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Retention', myshopifyDomain: `ret-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(store.id);
    const order = (name: string) => prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: new Date('2026-03-01T12:00:00Z'), currencyCode: 'EGP', currentTotalAmount: 100, customerKey: `key-${name}`, customerOrderIndex: 1 } });
    const evidence = (orderId: string, over: Record<string, unknown>) =>
      prisma.orderAttributionEvidence.create({
        data: {
          storeId: store.id, orderId, version: 1, model: 'LAST_NON_DIRECT', modelVersion: 1, lookbackDays: 7, reason: 'INITIAL', orderPlacedAt: new Date('2026-03-01T12:00:00Z'),
          state: 'ATTRIBUTED', channel: 'PAID_SOCIAL', provider: 'META', paid: true, touchCount: 2, winningIndex: 1,
          touches: [{ campaignExternalId: 'wrong' }, { campaignExternalId: 'c-meta-1' }], inputHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), ...over,
        } as never,
      });
    const paid = await order('paid');
    const insta = await order('insta');
    const organic = await order('organic');
    const old = await order('old');
    const bare = await order('bare');
    await evidence(paid.id, {});
    await evidence(insta.id, { provider: 'INSTAGRAM' });
    await evidence(organic.id, { paid: false, channel: 'ORGANIC_SEARCH', provider: null });
    await evidence(old.id, { supersededAt: new Date('2026-03-02T00:00:00Z') });
    void bare;

    const rows = await new CustomersRepository().rows(store.id, [paid.id, insta.id, organic.id, old.id, bare.id]);
    expect(rows.get(paid.id)?.campaign).toBe('META:c-meta-1');
    expect(rows.get(insta.id)?.campaign).toBe('META:c-meta-1'); // Instagram placements are the Meta platform
    expect(rows.get(organic.id)?.campaign).toBeNull();
    expect(rows.get(old.id)?.campaign).toBeNull();
    expect(rows.get(bare.id)?.campaign).toBeNull();
  });
});
