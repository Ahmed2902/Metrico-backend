import { describe, expect, it } from 'vitest';

import {
  actionValue,
  aggregateAdFacts,
  analyseCreatives,
  metricTotal,
  type AdDayRow,
  type AnalysisAdInput,
  type AnalysisProvider,
} from '../../../src/modules/creatives/creative-analysis.js';

const metaRow = (over: Partial<AdDayRow> & { actions?: unknown; video?: Record<string, unknown>; outbound?: number }): AdDayRow => ({
  adId: 'a', date: '2026-03-10', spend: 100, impressions: 10_000, clicks: 300, frequency: 1.5, conversions: 5, conversionValue: 500,
  providerMetrics: {
    outboundClicks: over.outbound ?? 200,
    actions: over.actions ?? [{ action_type: 'video_view', value: '3000' }, { action_type: 'landing_page_view', value: '150' }, { action_type: 'omni_add_to_cart', value: '40' }, { action_type: 'omni_initiated_checkout', value: '15' }],
    videoMetrics: over.video ?? { plays: [{ action_type: 'video_view', value: '8000' }], thruplay: [{ action_type: 'video_view', value: '1200' }], p25: '4000', p50: '2500', p75: '1500', p95: '900', p100: '800', avgTime: [{ action_type: 'video_view', value: '6.5' }] },
  },
  ...over,
});
const ttRow = (over: Partial<AdDayRow> = {}): AdDayRow => ({
  adId: 'a', date: '2026-03-10', spend: 100, impressions: 10_000, clicks: 250, frequency: null, conversions: 4, conversionValue: 400,
  providerMetrics: { videoPlayActions: 9000, videoWatched2s: 3500, videoWatched6s: 1400, videoViewsP25: 2500, videoViewsP50: 1800, videoViewsP75: 1200, videoViewsP100: 600 },
  ...over,
});

const input = (id: string, provider: AnalysisProvider, current: AdDayRow[], over: Partial<AnalysisAdInput> = {}): AnalysisAdInput => ({
  adId: id, provider, name: id, status: 'ACTIVE', format: 'VIDEO', currency: 'EGP', campaign: null, creative: null,
  current: aggregateAdFacts(provider, current), previous: aggregateAdFacts(provider, []), ...over,
});

describe('metric extraction', () => {
  it('sums numbers, strings, value objects and action lists, and returns null (not 0) for nothing', () => {
    expect(metricTotal('12')).toBe(12);
    expect(metricTotal([{ action_type: 'x', value: '3' }, { value: 4 }])).toBe(7);
    expect(metricTotal(null)).toBeNull();
    expect(metricTotal('')).toBeNull();
    expect(metricTotal([])).toBeNull();
    expect(actionValue([{ action_type: 'b', value: '2' }, { action_type: 'a', value: '5' }], ['a', 'b'])).toBe(5);
    expect(actionValue([{ action_type: 'c', value: '1' }], ['a'])).toBeNull();
    expect(actionValue(undefined, ['a'])).toBeNull();
  });
});

describe('aggregating a creative over days', () => {
  it('adds days, weights frequency by impressions and keeps a never-reported counter null', () => {
    const f = aggregateAdFacts('META', [metaRow({ date: '2026-03-09', impressions: 1000, frequency: 1 }), metaRow({ date: '2026-03-10', impressions: 3000, frequency: 2 })]);
    expect(f.days).toBe(2);
    expect(f.impressions).toBe(4000);
    expect(f.frequency).toBe(1.75);
    expect(f.video.hookViews).toBe(6000);
    expect(f.video.avgWatchSecondsWeighted).toEqual({ seconds: 6.5 * 16000, plays: 16000 });
    const none = aggregateAdFacts('META', [metaRow({ actions: [], video: {} })]);
    expect(none.addToCart).toBeNull();
    expect(none.video.plays).toBeNull();
  });

  it('reads TikTok video fields and has no landing or cart fields; Google has no video fields', () => {
    const t = aggregateAdFacts('TIKTOK', [ttRow()]);
    expect(t.video).toMatchObject({ plays: 9000, hookViews: 3500, holdViews: 1400, p100: 600 });
    expect(t.addToCart).toBeNull();
    const g = aggregateAdFacts('GOOGLE_ADS', [ttRow()]);
    expect(g.video.plays).toBeNull();
  });
});

describe('creative analysis', () => {
  it('computes hook, hold, retention and the funnel for a Meta video', () => {
    const { items } = analyseCreatives([input('v1', 'META', [metaRow({})])]);
    const v = items[0]!.video!;
    expect(v.state).toBe('KNOWN');
    expect(v.hook).toMatchObject({ seconds: 3, views: 3000, rate: 0.3, costPerView: 0.03 });
    expect(v.hold).toMatchObject({ label: 'ThruPlays', views: 1200, rate: 0.4 });
    expect(v.retention).toMatchObject({ p25: 0.5, p50: 0.3125, p75: 0.1875, p95: 0.1125, p100: 0.1 });
    expect(v.completionRate).toBe(0.1);
    expect(v.averageWatchSeconds).toBe(6.5);
    expect(v.largestDrop).toEqual({ stage: 'START_TO_25', rate: 0.5 });
    expect(items[0]!.funnel.map((s) => [s.key, s.count])).toEqual([['impressions', 10000], ['clicks', 200], ['landingPageViews', 150], ['addToCart', 40], ['initiateCheckout', 15], ['purchases', 5]]);
    expect(items[0]!.funnel[1]!.rateFromPrevious).toBe(0.02);
    expect(items[0]!.results).toMatchObject({ purchases: 5, roas: 5, costPerPurchase: 20, label: 'Reported by the ad platform, not Shopify' });
  });

  it('uses TikTok’s own definitions and says so', () => {
    const { items } = analyseCreatives([input('t1', 'TIKTOK', [ttRow()])]);
    const v = items[0]!.video!;
    expect(v.hook).toMatchObject({ seconds: 2, rate: 0.35 });
    expect(v.hold).toMatchObject({ label: '6-second views', rate: 0.4 });
    expect(v.definitions!.hook).toMatch(/2-second/);
    expect(items[0]!.funnel.find((s) => s.key === 'addToCart')!.count).toBeNull();
  });

  it('reads Google video as views and watch quartiles per impression, with hook and hold Unknown (AHM-243)', () => {
    const day = (date: string, impressions: number, views: number): AdDayRow => ({
      adId: 'g', date, spend: 100, impressions, clicks: 200, frequency: null, conversions: 3, conversionValue: 600,
      providerMetrics: { video: { views, viewRate: views / impressions, p25Rate: 0.2, p50Rate: 0.1, p75Rate: 0.05, p100Rate: 0.02 } },
    });
    const { items } = analyseCreatives([input('g1', 'GOOGLE_ADS', [day('2026-03-10', 10_000, 1500), day('2026-03-11', 30_000, 3000)], { format: 'VIDEO' })]);
    const v = items[0]!.video!;
    expect(v).toMatchObject({ state: 'KNOWN', retentionBase: 'IMPRESSIONS', plays: 4500, viewRate: 0.1125, completionRate: 0.02 });
    expect(v.hook).toMatchObject({ seconds: null, views: null, rate: null });
    expect(v.hold).toMatchObject({ label: null, rate: null });
    expect(v.reason).toMatch(/does not report a 3-second view count/);
    expect(v.retention).toEqual({ p25: 0.2, p50: 0.1, p75: 0.05, p95: null, p100: 0.02 });
    // The drop from impressions to the first quarter is not called a drop-off; the biggest later step is.
    expect(v.largestDrop).toEqual({ stage: 'P25_TO_50', rate: 0.5 });
    expect(v.definitions).toMatchObject({ hook: null, hold: null, views: expect.stringMatching(/30 seconds/), retention: expect.stringMatching(/per impression/) });
    expect(items[0]!.diagnosis.items.map((d) => d.code)).not.toContain('WEAK_HOOK');
  });

  it('leaves video Unknown with a reason: Google, no data, too few plays; and image ads have none', () => {
    const g = analyseCreatives([input('g1', 'GOOGLE_ADS', [ttRow()], { format: 'VIDEO' })]).items[0]!;
    expect(g.video).toMatchObject({ state: 'NO_VIDEO_DATA', reason: expect.stringMatching(/no video metrics/) });
    const none = analyseCreatives([input('m1', 'META', [metaRow({ actions: [], video: {} })])]).items[0]!;
    expect(none.video).toMatchObject({ state: 'NO_VIDEO_DATA' });
    expect(none.video!.hook.rate).toBeNull();
    const few = analyseCreatives([input('m2', 'META', [metaRow({ video: { plays: '40', p25: '10' } })])]).items[0]!;
    expect(few.video).toMatchObject({ state: 'INSUFFICIENT_SAMPLE' });
    const image = analyseCreatives([input('i1', 'META', [metaRow({ video: {}, actions: [] })], { format: 'IMAGE' })]).items[0]!;
    expect(image.mediaType).toBe('IMAGE');
    expect(image.video).toBeNull();
  });

  it('gives no diagnosis without three comparable ads, or below the impression floor', () => {
    const two = analyseCreatives([input('a', 'META', [metaRow({})]), input('b', 'META', [metaRow({})])]);
    expect(two.items.every((i) => i.diagnosis.state === 'NEEDS_PEERS' && i.diagnosis.items.length === 0)).toBe(true);
    const tiny = analyseCreatives([input('c', 'META', [metaRow({ impressions: 500 })])]);
    expect(tiny.items[0]!.diagnosis.state).toBe('INSUFFICIENT_SAMPLE');
    expect(tiny.items[0]!.video!.hook.rate).toBeNull();
  });

  // Four peers at hook 30% and hold 40%, and a subject whose hook or hold differs.
  const peers = (n = 4) => Array.from({ length: n }, (_, i) => input(`p${i}`, 'META', [metaRow({})]));
  const subject = (over: Parameters<typeof metaRow>[0]) => analyseCreatives([...peers(), input('subject', 'META', [metaRow(over)])]).items.find((i) => i.adId === 'subject')!;

  it('flags a weak hook against the account’s own median, with the numbers', () => {
    const s = subject({ actions: [{ action_type: 'video_view', value: '1500' }, { action_type: 'omni_add_to_cart', value: '40' }] });
    const d = s.diagnosis.items.find((x) => x.code === 'WEAK_HOOK')!;
    expect(d).toBeDefined();
    expect(d.evidence).toEqual([{ metric: 'hookRate', value: 0.15, benchmark: 0.3, unit: 'RATE' }]);
    expect(d.summary).toMatch(/15%/);
    expect(d.summary).toMatch(/30%/);
  });

  it('flags a good hook with poor hold, with the biggest drop', () => {
    const s = subject({ video: { plays: '8000', thruplay: '300', p25: '4000', p50: '2500', p75: '1500', p95: '900', p100: '800' } });
    const d = s.diagnosis.items.find((x) => x.code === 'GOOD_HOOK_POOR_HOLD')!;
    expect(d).toBeDefined();
    expect(d.summary).toMatch(/start to 25/);
    expect(s.diagnosis.items.some((x) => x.code === 'WEAK_HOOK')).toBe(false);
  });

  it('flags watched-but-not-clicking and clicks-not-reaching-cart', () => {
    const noClick = subject({ outbound: 50 });
    expect(noClick.diagnosis.items.map((x) => x.code)).toContain('WATCHED_BUT_NOT_CLICKING');
    const noCart = subject({ actions: [{ action_type: 'video_view', value: '3000' }, { action_type: 'omni_add_to_cart', value: '4' }] });
    expect(noCart.diagnosis.items.map((x) => x.code)).toContain('CLICKS_NOT_REACHING_CART');
  });

  it('marks a clearly stronger creative as a candidate to scale', () => {
    const s = subject({ actions: [{ action_type: 'video_view', value: '4500' }, { action_type: 'omni_add_to_cart', value: '60' }], outbound: 300, conversions: 10 });
    const d = s.diagnosis.items.find((x) => x.code === 'STRONG_ACROSS_FUNNEL')!;
    expect(d).toMatchObject({ tone: 'GOOD' });
    expect(d.summary).toMatch(/Check the Shopify result/);
  });

  it('does not compare images with videos or one platform with another', () => {
    const items = analyseCreatives([...peers(), input('img', 'META', [metaRow({ video: {}, actions: [] })], { format: 'IMAGE' }), input('tt', 'TIKTOK', [ttRow()])]).items;
    expect(items.find((i) => i.adId === 'img')!.diagnosis.state).toBe('NEEDS_PEERS');
    expect(items.find((i) => i.adId === 'tt')!.diagnosis.state).toBe('NEEDS_PEERS');
  });

  it('reports change against the previous period in rate points', () => {
    const prev = aggregateAdFacts('META', [metaRow({ actions: [{ action_type: 'video_view', value: '2000' }] })]);
    const { items } = analyseCreatives([input('v', 'META', [metaRow({})], { previous: prev })]);
    expect(items[0]!.change.hookRatePoints).toBe(0.1);
    expect(items[0]!.change.spend).toBe(0);
  });
});
