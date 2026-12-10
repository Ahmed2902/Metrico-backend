import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { prisma } from '../../../src/lib/prisma.js';
import { CreativesService, creativeAnalysisQuerySchema } from '../../../src/modules/creatives/creatives.service.js';
import { CreativesMcpToolExecutor } from '../../../src/modules/mcp/tools/creatives-mcp-tools.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-03-18T10:00:00.000Z');
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const metaPm = (hook: number, over: Record<string, unknown> = {}) => ({
  outboundClicks: 200,
  actions: [{ action_type: 'video_view', value: String(hook) }, { action_type: 'omni_add_to_cart', value: '40' }, { action_type: 'landing_page_view', value: '150' }],
  videoMetrics: { plays: [{ action_type: 'video_view', value: '8000' }], thruplay: [{ action_type: 'video_view', value: '1200' }], p25: '4000', p50: '2500', p75: '1500', p100: '800' },
  ...over,
});

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Analysis', myshopifyDomain: `an-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const meta = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'META', providerEntityId: `act-${unique}`, name: 'Meta', currency: 'EGP' } });
  const google = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'GOOGLE_ADS', providerEntityId: `cus-${unique}`, name: 'Google', currency: 'EGP' } });
  const makeAd = async (account: { id: string }, key: string, format: string, withVideo: boolean) => {
    const campaign = await prisma.advertisingCampaign.create({ data: { accountId: account.id, providerEntityId: `camp-${key}-${unique}`, name: `Campaign ${key}` } });
    const creative = await prisma.advertisingCreative.create({ data: { accountId: account.id, providerEntityId: `cre-${key}-${unique}`, title: `Title ${key}`, body: 'Body', thumbnailUrl: `https://cdn.example/${key}.jpg`, videoId: withVideo ? `vid-${key}` : null } });
    return prisma.advertisingAd.create({ data: { accountId: account.id, campaignId: campaign.id, creativeId: creative.id, providerEntityId: `ad-${key}-${unique}`, name: `Ad ${key}`, format, effectiveStatus: 'ACTIVE' } });
  };
  const metric = (account: { id: string }, ad: { id: string }, date: string, spend: number, impressions: number, providerMetrics: unknown, conversions: number | null = 5) =>
    prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId: account.id, adId: ad.id, level: 'AD', date: d(date), currency: 'EGP', spend, impressions, clicks: 300, conversions, conversionValue: conversions === null ? null : conversions * 100, frequency: 1.5, providerMetrics: providerMetrics as never } });

  // Four Meta videos with the same hook (30%), one with a hook of 12%. Different days in the current window.
  const ads = [] as Array<{ id: string; name: string }>;
  for (const key of ['A', 'B', 'C', 'D']) {
    const ad = await makeAd(meta, key, 'VIDEO', true);
    ads.push(ad);
    await metric(meta, ad, '2026-03-12', 100, 10_000, metaPm(3000));
  }
  const weak = await makeAd(meta, 'W', 'VIDEO', true);
  await metric(meta, weak, '2026-03-12', 90, 10_000, metaPm(1200));
  // A previous-period day for the weak one, with a better hook.
  await metric(meta, weak, '2026-03-02', 90, 10_000, metaPm(3000));
  // An image ad, too small to analyse, and a Google ad.
  const small = await makeAd(meta, 'S', 'IMAGE', false);
  await metric(meta, small, '2026-03-12', 5, 400, { outboundClicks: 5, actions: [] });
  const g = await makeAd(google, 'G', 'VIDEO', false);
  await metric(google, g, '2026-03-12', 40, 5_000, null, null);
  return { storeId: store.id, accounts: [meta, google], weak, ads, small, google: g };
}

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

const scopeOf = (accounts: unknown[]) => ({ resolve: async () => ({ accounts }) }) as never;
const query = (extra: Record<string, string> = {}) => creativeAnalysisQuerySchema.parse({ days: '14', ...extra });

describeDatabase('Creative analysis with a real database (AHM-242)', () => {
  it('computes hook and hold from the stored platform fields and flags the weak hook against the account median', async () => {
    const s = await setup();
    const res = await new CreativesService(undefined, scopeOf(s.accounts), () => NOW).analysis(s.storeId, query());
    expect(res.range).toMatchObject({ from: '2026-03-05', to: '2026-03-18', days: 14 });
    expect(res.comparison).toEqual({ from: '2026-02-19', to: '2026-03-04' });
    const weak = res.items.find((i) => i.adId === s.weak.id)!;
    expect(weak.mediaType).toBe('VIDEO');
    expect(weak.video).toMatchObject({ state: 'KNOWN', hook: { seconds: 3, views: 1200, rate: 0.12 }, hold: { label: 'ThruPlays', rate: 1 } });
    expect(weak.diagnosis.state).toBe('READY');
    expect(weak.diagnosis.items.map((x) => x.code)).toContain('WEAK_HOOK');
    // The previous period (2 March) had a 30% hook, so the change is -18 points.
    expect(weak.change.hookRatePoints).toBe(-0.18);
    const typical = res.items.find((i) => i.adId === s.ads[0]!.id)!;
    expect(typical.video!.hook.rate).toBe(0.3);
    expect(typical.diagnosis.items.map((x) => x.code)).not.toContain('WEAK_HOOK');
    const bench = res.benchmarks.find((b) => b.provider === 'META' && b.mediaType === 'VIDEO')!;
    expect(bench).toMatchObject({ peers: 5, hookRate: 0.3 });
  });

  it('leaves out ads below the impression floor, labels Google video as Unknown, and never says 0 for what is not reported', async () => {
    const s = await setup();
    const res = await new CreativesService(undefined, scopeOf(s.accounts), () => NOW).analysis(s.storeId, query());
    expect(res.items.find((i) => i.adId === s.small.id)).toBeUndefined();
    const g = res.items.find((i) => i.adId === s.google.id)!;
    expect(g.video).toMatchObject({ state: 'NO_VIDEO_DATA', retentionBase: 'IMPRESSIONS' });
    expect(g.results.purchases).toBeNull();
    expect(g.results.roas).toBeNull();
    expect(g.funnel.find((f) => f.key === 'addToCart')!.count).toBeNull();
  });

  it('filters by media type and provider, and returns one ad in detail or a 404', async () => {
    const s = await setup();
    const svc = new CreativesService(undefined, scopeOf(s.accounts), () => NOW);
    expect((await svc.analysis(s.storeId, query({ provider: 'GOOGLE_ADS' }))).items.map((i) => i.provider)).toEqual(['GOOGLE_ADS']);
    expect((await svc.analysis(s.storeId, query({ mediaType: 'IMAGE' }))).items).toEqual([]);
    const detail = await svc.analysisDetail(s.storeId, s.weak.id, query());
    expect(detail.item.adId).toBe(s.weak.id);
    await expect(svc.analysisDetail(s.storeId, s.small.id, query())).rejects.toMatchObject({ code: 'CREATIVE_ANALYSIS_NOT_FOUND' });
  });

  it('says so when the plan needs an ad channel chosen, and when no ad account is connected', async () => {
    const s = await setup();
    const blocked = { resolve: async () => { throw new AppError('Pick a channel', 409, 'PLAN_CHANNEL_SELECTION_REQUIRED'); } } as never;
    expect(await new CreativesService(undefined, blocked, () => NOW).analysis(s.storeId, query())).toMatchObject({ state: 'BLOCKED', blocked: 'PLAN_CHANNEL_SELECTION_REQUIRED', items: [] });
    expect(await new CreativesService(undefined, scopeOf([]), () => NOW).analysis(s.storeId, query())).toMatchObject({ state: 'NO_AD_ACCOUNT', items: [] });
  });

  it('rejects bad ranges, and the MCP tool returns the same numbers as the service', async () => {
    const s = await setup();
    const svc = new CreativesService(undefined, scopeOf(s.accounts), () => NOW);
    await expect(svc.analysis(s.storeId, query({ from: '2026-03-10', to: '2026-03-01' }))).rejects.toMatchObject({ code: 'CREATIVES_BAD_RANGE' });
    await expect(svc.analysis(s.storeId, { from: '2026-03-10' })).rejects.toThrow();
    const rest = await svc.analysis(s.storeId, { days: '14' });
    const mcp = new CreativesMcpToolExecutor(svc);
    expect(await mcp.call(s.storeId, 'metrico_get_creative_analysis', { days: 14 })).toEqual(rest);
    expect(((await mcp.call(s.storeId, 'metrico_get_creative_analysis', { adId: s.weak.id, days: 14 })) as { item: { adId: string } }).item.adId).toBe(s.weak.id);
  });
});
