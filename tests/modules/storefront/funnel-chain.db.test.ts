import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { StorefrontRepository } from '../../../src/modules/storefront/storefront.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const at = (iso: string) => new Date(iso);

async function store() {
  const unique = randomUUID();
  const created = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Chain', myshopifyDomain: `chain-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(created.id);
  return created.id;
}

const session = (storeId: string, startedAt: string, over: Record<string, unknown>, touches: Array<Record<string, unknown>>) =>
  prisma.storefrontSession.create({
    data: {
      storeId, browserSessionId: randomUUID(), startedAt: at(startedAt), endedAt: new Date(at(startedAt).getTime() + 60_000), lastSourceReceivedAt: at(startedAt),
      eventCount: 1, retentionExpiresAt: at('2027-03-01T00:00:00.000Z'),
      touches: { create: touches.map((t, i) => ({ ordinal: i + 1, eventAt: at(startedAt), source: 'UTM', ...t })) },
      ...over,
    } as never,
  });

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.storefrontSession.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('campaign funnel read (AHM-260)', () => {
  it('counts each stage once per session by the first touch that carries a campaign, and says how much paid traffic carries one', async () => {
    const storeId = await store();
    const day = '2026-03-08T10:00:00.000Z';
    // Meta campaign m1: three sessions, two view a product, one adds to cart, one starts and completes checkout.
    await session(storeId, day, { productViewCount: 1, addToCartCount: 1, checkoutStartedAt: at(day), checkoutCompletedAt: at(day) }, [{ metaCampaignExternalId: 'm1', acquisitionPaid: true }]);
    await session(storeId, day, { productViewCount: 2 }, [{ metaCampaignExternalId: 'm1', acquisitionPaid: true }]);
    await session(storeId, day, {}, [{ metaCampaignExternalId: 'm1', acquisitionPaid: true }]);
    // A session whose first touch had no campaign and a later touch did: the campaign touch counts.
    await session(storeId, day, { productViewCount: 1 }, [{ acquisitionPaid: false }, { tiktokCampaignExternalId: 't9' }]);
    // Paid, but no campaign id anywhere: counted as paid, not as linked.
    await session(storeId, day, {}, [{ acquisitionPaid: true }]);
    // Organic: in neither number.
    await session(storeId, day, {}, [{ acquisitionPaid: false }]);
    // Outside the window.
    await session(storeId, '2026-02-01T10:00:00.000Z', {}, [{ metaCampaignExternalId: 'm1', acquisitionPaid: true }]);

    const read = await new StorefrontRepository().campaignFunnel(storeId, at('2026-03-08T00:00:00.000Z'), at('2026-03-08T23:59:59.999Z'));
    const m1 = read.rows.find((r) => r.campaignExternalId === 'm1')!;
    expect(m1).toMatchObject({ provider: 'META', sessions: 3, productViewSessions: 2, addToCartSessions: 1, checkoutStartedSessions: 1, checkoutCompletedSessions: 1 });
    expect(read.rows.find((r) => r.campaignExternalId === 't9')).toMatchObject({ provider: 'TIKTOK', sessions: 1, productViewSessions: 1 });
    // Paid or campaign-tagged: the 3 Meta sessions, the tiktok one, and the paid session without a campaign.
    expect(read.paidSessions).toBe(5);
    expect(read.campaignSessions).toBe(4);
  });
});
