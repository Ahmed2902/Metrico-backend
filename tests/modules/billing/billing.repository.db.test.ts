import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BillingRepository } from '../../../src/modules/billing/billing.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
let storeId = '';

afterEach(async () => {
  if (!storeId) return;
  await prisma.storeSubscription.deleteMany({ where: { storeId } });
  await prisma.store.delete({ where: { id: storeId } });
});

describeDatabase('a new store reads its plan in parallel', () => {
  it('makes one subscription and never changes one that exists', async () => {
    const unique = randomUUID();
    storeId = (await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Race', myshopifyDomain: `race-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } })).id;
    const repository = new BillingRepository();
    const now = new Date();
    const data = { storeId, selectedPlan: 'ESSENTIALS', status: 'TRIALING', provider: 'INTERNAL', trialStartedAt: now, trialEndsAt: now } as const;
    const made = await Promise.all(Array.from({ length: 12 }, () => repository.createSubscription(data)));
    expect(new Set(made.map((s) => s.id)).size).toBe(1);

    await repository.updateSubscription(storeId, { status: 'ACTIVE' });
    expect((await repository.createSubscription(data)).status).toBe('ACTIVE');
  });
});
