import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { prisma } from '../../../src/lib/prisma.js';
import { CreativesService, topCreativesQuerySchema } from '../../../src/modules/creatives/creatives.service.js';
import { CreativesMcpToolExecutor } from '../../../src/modules/mcp/tools/creatives-mcp-tools.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
// Wednesday 18 March 2026. The last completed Sunday-to-Saturday week is 8 to 14 March; the one before is 1 to 7 March.
const NOW = new Date('2026-03-18T10:00:00.000Z');
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Creatives', myshopifyDomain: `cr-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  const meta = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'META', providerEntityId: `act-${unique}`, name: 'Meta', currency: 'EGP' } });
  const tiktok = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'TIKTOK', providerEntityId: `adv-${unique}`, name: 'TikTok', currency: 'EGP' } });
  const google = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'GOOGLE_ADS', providerEntityId: `cus-${unique}`, name: 'Google', currency: 'EGP' } });

  const makeAd = async (account: { id: string }, key: string, name: string, creative?: { title: string; body: string }) => {
    const campaign = await prisma.advertisingCampaign.create({ data: { accountId: account.id, providerEntityId: `camp-${key}-${unique}`, name: `Campaign ${key}` } });
    const c = creative ? await prisma.advertisingCreative.create({ data: { accountId: account.id, providerEntityId: `cre-${key}-${unique}`, ...creative, thumbnailUrl: `https://cdn.example/${key}.jpg`, callToActionType: 'SHOP_NOW' } }) : null;
    const ad = await prisma.advertisingAd.create({ data: { accountId: account.id, campaignId: campaign.id, creativeId: c?.id ?? null, providerEntityId: `ad-${key}-${unique}`, name, format: 'VIDEO', effectiveStatus: 'ACTIVE' } });
    return ad;
  };
  const metric = (account: { id: string }, ad: { id: string }, date: string, v: { spend: number; impressions: number; clicks: number; conversions: number | null; frequency: number | null }) =>
    prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId: account.id, adId: ad.id, level: 'AD', date: d(date), currency: 'EGP', spend: v.spend, impressions: v.impressions, clicks: v.clicks, conversions: v.conversions, frequency: v.frequency } });

  // Meta ad A: platform says 20 purchases; the pixel saw 6 last-touch purchases. Fatigued: frequency up, CTR down, CPA up.
  const adA = await makeAd(meta, 'A', 'Meta winner', { title: 'Summer sale', body: 'Handmade in Cairo' });
  await metric(meta, adA, '2026-03-02', { spend: 100, impressions: 10_000, clicks: 400, conversions: 10, frequency: 1.5 });
  await metric(meta, adA, '2026-03-09', { spend: 120, impressions: 10_000, clicks: 200, conversions: 10, frequency: 2.4 });
  await metric(meta, adA, '2026-03-10', { spend: 120, impressions: 10_000, clicks: 200, conversions: 10, frequency: 2.4 });
  // Meta ad B: no first-party attribution, so the platform number is used.
  const adB = await makeAd(meta, 'B', 'Meta other');
  await metric(meta, adB, '2026-03-09', { spend: 50, impressions: 5_000, clicks: 100, conversions: 9, frequency: 1.2 });
  // TikTok ad: platform-reported only.
  const adT = await makeAd(tiktok, 'T', 'TikTok clip', { title: 'Clip', body: 'Watch' });
  await metric(tiktok, adT, '2026-03-10', { spend: 80, impressions: 8_000, clicks: 160, conversions: 12, frequency: 1.3 });
  // Google ad: reports no purchases and no frequency. It is left out and counted.
  const adG = await makeAd(google, 'G', 'Google ad');
  await metric(google, adG, '2026-03-10', { spend: 30, impressions: 3_000, clicks: 60, conversions: null, frequency: null });
  // An ad outside the week is not ranked.
  await metric(meta, adB, '2026-03-20', { spend: 999, impressions: 99_999, clicks: 9_999, conversions: 99, frequency: 3 });

  await prisma.storefrontAttributionDaily.create({
    data: { storeId: store.id, bucketDate: d('2026-03-10'), dimension: 'META_AD', dimensionKey: `meta-ad:${adA.providerEntityId}`, source: 'META', metaAdExternalId: adA.providerEntityId, touchedSessionCount: 40, lastTouchPurchaseSessionCount: 4, linkedPurchaseSessionCount: 6 },
  });
  await prisma.storefrontAttributionDaily.create({
    data: { storeId: store.id, bucketDate: d('2026-03-12'), dimension: 'META_AD', dimensionKey: `meta-ad:${adA.providerEntityId}:2`, source: 'META', metaAdExternalId: adA.providerEntityId, touchedSessionCount: 10, lastTouchPurchaseSessionCount: 2, linkedPurchaseSessionCount: 2 },
  });
  return { storeId: store.id, accounts: [meta, tiktok, google], adA, adB, adT, adG };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.storefrontAttributionDaily.deleteMany({ where: { storeId } });
    await prisma.advertisingDailyMetric.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAd.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingCreative.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingCampaign.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAccount.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

const scopeOf = (accounts: unknown[]) => ({ resolve: async () => ({ accounts }) }) as never;
const query = (extra: Record<string, string> = {}) => topCreativesQuerySchema.parse(extra);

describeDatabase('Top creatives with a real database (AHM-190)', () => {
  it('ranks across providers with the basis on every item, and counts the ad that has no result', async () => {
    const s = await setup();
    const service = new CreativesService(undefined, scopeOf(s.accounts), () => NOW);
    const res = await service.topCreatives(s.storeId, query());
    expect(res.range).toEqual({ from: '2026-03-08', to: '2026-03-14', timezone: 'Africa/Cairo' });
    expect(res.comparison).toEqual({ from: '2026-03-01', to: '2026-03-07' });
    expect(res.state).toBe('OK');
    // A: 6 Shopify last-touch purchases (the platform said 20). TikTok 12, B 9 are platform-reported.
    expect(res.items.map((i) => [i.rank, i.name, i.result.basis, i.result.purchases])).toEqual([
      [1, 'TikTok clip', 'PROVIDER_REPORTED_PURCHASES', 12],
      [2, 'Meta other', 'PROVIDER_REPORTED_PURCHASES', 9],
      [3, 'Meta winner', 'SHOPIFY_LAST_TOUCH_PURCHASES', 6],
    ]);
    expect(res.mixedBasis).toBe(true);
    expect(res.excluded).toEqual({ withoutResult: 1, belowImpressions: 0 });
    const winner = res.items[2]!;
    expect(winner.result.providerReportedPurchases).toBe(20);
    expect(winner.creative).toMatchObject({ title: 'Summer sale', body: 'Handmade in Cairo', callToAction: 'SHOP_NOW', thumbnailUrl: expect.stringContaining('A.jpg') });
    expect(winner).toMatchObject({ provider: 'META', format: 'VIDEO', spend: 240, impressions: 20_000, clicks: 400, campaign: { name: 'Campaign A' } });
  });

  it('shows fatigue symptoms for the worn ad, and Unknown where there is no frequency or no week before', async () => {
    const s = await setup();
    const res = await new CreativesService(undefined, scopeOf(s.accounts), () => NOW).topCreatives(s.storeId, query());
    // Week before: 100 spend, 10k impressions, 400 clicks, freq 1.5. This week: 240, 20k, 400 clicks, freq 2.4.
    const winner = res.items.find((i) => i.name === 'Meta winner')!;
    expect(winner.fatigue.state).toBe('SIGNALS');
    expect(winner.fatigue.changes.frequency).toBeCloseTo(0.6, 5);
    expect(res.items.find((i) => i.name === 'TikTok clip')!.fatigue).toMatchObject({ state: 'UNKNOWN', reason: 'NOT_ENOUGH_IMPRESSIONS' });
  });

  it('limits to one provider, and the MCP tool returns the same numbers as the service', async () => {
    const s = await setup();
    const service = new CreativesService(undefined, scopeOf(s.accounts), () => NOW);
    const meta = await service.topCreatives(s.storeId, query({ provider: 'META' }));
    expect(meta.items.every((i) => i.provider === 'META')).toBe(true);
    const rest = await service.topCreatives(s.storeId, query());
    const mcp = (await new CreativesMcpToolExecutor(service).call(s.storeId, 'metrico_get_top_creatives', {})) as typeof rest;
    expect(mcp).toEqual(rest);
  });

  it('says so when the plan needs an ad channel chosen, and when no ad account is connected', async () => {
    const s = await setup();
    const blocked = { resolve: async () => { throw new AppError('Pick a channel', 409, 'PLAN_CHANNEL_SELECTION_REQUIRED'); } } as never;
    expect(await new CreativesService(undefined, blocked, () => NOW).topCreatives(s.storeId, query())).toMatchObject({ state: 'BLOCKED', blocked: 'PLAN_CHANNEL_SELECTION_REQUIRED', items: [] });
    expect(await new CreativesService(undefined, scopeOf([]), () => NOW).topCreatives(s.storeId, query())).toMatchObject({ state: 'NO_AD_ACCOUNT', items: [] });
  });

  it('a week earlier has its own window', async () => {
    const s = await setup();
    const res = await new CreativesService(undefined, scopeOf(s.accounts), () => NOW).topCreatives(s.storeId, query({ weeksAgo: '1' }));
    expect(res.range).toMatchObject({ from: '2026-03-01', to: '2026-03-07' });
    expect(res.items.map((i) => i.name)).toEqual(['Meta winner']);
  });
});
