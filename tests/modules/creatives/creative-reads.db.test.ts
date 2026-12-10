import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { loadCreativeReads } from '../../../src/modules/creatives/creative-reads.js';
import { CreativesRepository } from '../../../src/modules/creatives/creatives.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
// Wednesday 9 December 2026: the window is the four whole weeks ending Tuesday 8 December, so the current week starts on 2 December.
const NOW = new Date('2026-12-09T10:00:00.000Z');
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const addDays = (iso: string, n: number) => new Date(d(iso).getTime() + n * 86_400_000).toISOString().slice(0, 10);

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.advertisingDailyMetric.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAd.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingCreative.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingCampaign.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAccount.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

async function setup(options: { videoLengthSeconds?: number } = {}) {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Reads', myshopifyDomain: `rd-${unique}.myshopify.com`, currencyCode: 'USD', ianaTimezone: 'UTC' } });
  storeIds.push(store.id);
  const account = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'META', providerEntityId: `act-${unique}`, name: 'Meta', currency: 'USD' } });
  const campaign = await prisma.advertisingCampaign.create({ data: { accountId: account.id, providerEntityId: `camp-${unique}`, name: 'Sales', objective: 'OUTCOME_SALES' } });
  const creative = await prisma.advertisingCreative.create({
    data: { accountId: account.id, providerEntityId: `cre-${unique}`, name: 'Hero video', videoId: 'vid-1', providerData: options.videoLengthSeconds ? { videoLengthSeconds: options.videoLengthSeconds } : {}, providerCreatedAt: d('2026-11-01') },
  });
  const ad = await prisma.advertisingAd.create({ data: { accountId: account.id, campaignId: campaign.id, creativeId: creative.id, providerEntityId: `ad-${unique}`, name: 'Hero ad', format: 'VIDEO', effectiveStatus: 'ACTIVE' } });
  for (let day = 0; day < 28; day++) {
    const date = addDays('2026-11-11', day);
    await prisma.advertisingDailyMetric.create({
      data: {
        metricKey: `m-${randomUUID()}`, accountId: account.id, adId: ad.id, level: 'AD', date: d(date), currency: 'USD', spend: 10, impressions: 1_000, clicks: 20, frequency: 1.5,
        providerMetrics: {
          actions: [{ action_type: 'link_click', value: '15' }],
          videoMetrics: {
            sec3: [{ action_type: 'video_view', value: '300' }],
            plays: [{ action_type: 'video_play', value: '500' }],
            thruplay: [{ action_type: 'video_view', value: '120' }],
            p25: [{ action_type: 'video_view', value: '250' }], p50: [{ action_type: 'video_view', value: '180' }],
            p75: [{ action_type: 'video_view', value: '140' }], p95: [{ action_type: 'video_view', value: '100' }], p100: [{ action_type: 'video_view', value: '90' }],
          },
        },
      },
    });
  }
  return { storeId: store.id, adId: ad.id, creativeId: creative.id, account };
}

const scope = (accounts: unknown[]) => ({ resolve: async () => ({ accounts }) }) as never;

describeDatabase('Per-creative reads with a real database (AHM-259)', () => {
  it('reads one creative from four whole weeks, with its length in seconds, product, objective, age and credited orders', async () => {
    const s = await setup({ videoLengthSeconds: 20 });
    const result = await loadCreativeReads(s.storeId, NOW, {
      repository: new CreativesRepository(),
      scope: scope([s.account]),
      breakEven: {
        adProducts: async () => new Map([[s.adId, ['product-1']]]),
        creditedOrdersByAd: async () => new Map([[`META:${(await prisma.advertisingAd.findUniqueOrThrow({ where: { id: s.adId } })).providerEntityId}`, 12]]),
      },
    });
    expect(result?.window).toMatchObject({ from: '2026-11-11', to: '2026-12-08' });
    expect(result?.window.weekStarts).toEqual(['2026-11-11', '2026-11-18', '2026-11-25', '2026-12-02']);
    const [read] = result!.reads;
    expect(read).toMatchObject({ creativeId: s.creativeId, media: 'VIDEO', productId: 'product-1', objective: 'OUTCOME_SALES', ageDays: 37 });
    expect(read?.current).toMatchObject({ spend: 70, impressions: 7_000, spendShare: 1, creditedOrders: 12 });
    // 3-second plays come from sec3: 300 of 1,000 impressions. Hold is ThruPlays over those: 120 / 300.
    expect(read?.video).toMatchObject({ state: 'KNOWN', hookRate: 0.3, holdRate: 0.4, lengthSeconds: 20 });
    expect(read?.video?.curve[0]).toEqual({ at: 0.25, reachedRate: 0.5, atSeconds: 5 });
    expect(read?.series).toHaveLength(4);
    expect(read?.evidence.level).toBe('HIGH');
  });

  it('keeps the length and the product Unknown when the platform gave none, and the orders Unknown when the pixel credited none', async () => {
    const s = await setup();
    const result = await loadCreativeReads(s.storeId, NOW, {
      repository: new CreativesRepository(),
      scope: scope([s.account]),
      breakEven: { adProducts: async () => new Map(), creditedOrdersByAd: async () => null },
    });
    const [read] = result!.reads;
    expect(read?.video?.lengthSeconds).toBeNull();
    expect(read?.video?.curve[0]?.atSeconds).toBeNull();
    expect(read?.productId).toBeNull();
    expect(read?.current.creditedOrders).toBeNull();
    expect(read?.evidence.level).toBe('MEDIUM');
  });

  it('returns no reads, not an error, when the store has no ad account', async () => {
    const s = await setup();
    const result = await loadCreativeReads(s.storeId, NOW, { repository: new CreativesRepository(), scope: scope([]), breakEven: { adProducts: async () => new Map(), creditedOrdersByAd: async () => null } });
    expect(result).toMatchObject({ reads: [], blocked: null });
  });
});
