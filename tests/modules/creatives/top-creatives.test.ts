import { describe, expect, it } from 'vitest';

import { CREATIVE_FATIGUE_THRESHOLDS, creativeFatigueSignals } from '../../../src/modules/intelligence/index.js';
import { creativeFatigueRule as rule } from '../../../src/modules/intelligence/rules/intelligence.rules.js';
import { MIN_RANKED_IMPRESSIONS, rankTopCreatives, type AdWindowMetrics, type CreativeAdInput } from '../../../src/modules/creatives/top-creatives.js';

const win = (over: Partial<AdWindowMetrics> = {}): AdWindowMetrics => ({ spend: 100, impressions: 10_000, clicks: 300, purchases: 10, frequency: 1.5, ...over });
let n = 0;
const ad = (over: Partial<CreativeAdInput> = {}): CreativeAdInput => ({
  adId: `ad-${++n}`, provider: 'META', name: `Ad ${n}`, status: 'ACTIVE', format: 'VIDEO', currency: 'EGP', campaign: { id: 'c1', name: 'Camp' },
  creative: { name: 'C', title: 'Headline', body: 'Copy', callToAction: 'SHOP_NOW', imageUrl: null, thumbnailUrl: 'https://cdn/x.jpg', hasVideo: true },
  current: win(), previous: win(), firstPartyPurchases: null, ...over,
});

describe('ranking basis', () => {
  it('uses Shopify last-touch purchases where the ad has first-party attribution, even when that is fewer than the platform says', () => {
    const { items } = rankTopCreatives([ad({ adId: 'a', current: win({ purchases: 50 }), firstPartyPurchases: 4 })], { limit: 10 });
    expect(items[0]!.result).toMatchObject({ basis: 'SHOPIFY_LAST_TOUCH_PURCHASES', purchases: 4, providerReportedPurchases: 50 });
    expect(items[0]!.result.basisLabel).toMatch(/Shopify/);
  });

  it('falls back to platform-reported purchases, labelled as such, for an ad with no first-party attribution', () => {
    const { items } = rankTopCreatives([ad({ provider: 'TIKTOK', current: win({ purchases: 7 }) })], { limit: 10 });
    expect(items[0]!.result).toMatchObject({ basis: 'PROVIDER_REPORTED_PURCHASES', purchases: 7 });
    expect(items[0]!.result.basisLabel).toMatch(/not Shopify truth/);
  });

  it('every ranked item carries a basis, and the response says when the bases are mixed', () => {
    const out = rankTopCreatives([ad({ firstPartyPurchases: 5 }), ad({ provider: 'TIKTOK' })], { limit: 10 });
    expect(out.items.every((i) => i.result.basis)).toBe(true);
    expect(out.mixedBasis).toBe(true);
    expect(rankTopCreatives([ad(), ad()], { limit: 10 }).mixedBasis).toBe(false);
  });

  it('a first-party count of 0 is a real result: the ad is not ranked on the platform number instead', () => {
    const out = rankTopCreatives([ad({ current: win({ purchases: 30 }), firstPartyPurchases: 0 })], { limit: 10 });
    expect(out.items).toEqual([]);
  });
});

describe('ranking order and exclusions', () => {
  it('orders by purchases, then cheaper cost per purchase, then spend', () => {
    const out = rankTopCreatives(
      [
        ad({ adId: 'few', current: win({ purchases: 5, spend: 50 }) }),
        ad({ adId: 'cheap', current: win({ purchases: 10, spend: 100 }) }),
        ad({ adId: 'dear', current: win({ purchases: 10, spend: 400 }) }),
      ],
      { limit: 10 },
    );
    expect(out.items.map((i) => [i.rank, i.adId])).toEqual([[1, 'cheap'], [2, 'dear'], [3, 'few']]);
    expect(out.items[0]!.result.costPerPurchase).toBe(10);
  });

  it('respects the limit but still reports how many ranked', () => {
    const out = rankTopCreatives([ad(), ad(), ad()], { limit: 2 });
    expect(out.items).toHaveLength(2);
    expect(out.ranked).toBe(3);
  });

  it('leaves out an ad with no result known (platform reports none, no first-party), and counts it', () => {
    const out = rankTopCreatives([ad({ provider: 'GOOGLE_ADS', current: win({ purchases: null }) })], { limit: 10 });
    expect(out.items).toEqual([]);
    expect(out.excluded.withoutResult).toBe(1);
  });

  it('leaves out an ad with too few impressions, and an ad with no purchases', () => {
    const out = rankTopCreatives([ad({ current: win({ impressions: MIN_RANKED_IMPRESSIONS - 1 }) }), ad({ current: win({ purchases: 0 }) })], { limit: 10 });
    expect(out.items).toEqual([]);
    expect(out.excluded.belowImpressions).toBe(1);
  });

  it('keeps creative metadata, trims long copy and never invents a missing field', () => {
    const long = 'x'.repeat(500);
    const { items } = rankTopCreatives([ad({ creative: { name: null, title: null, body: long, callToAction: null, imageUrl: null, thumbnailUrl: null, hasVideo: false } }), ad({ creative: null })], { limit: 10 });
    expect(items[0]!.creative!.body!.length).toBeLessThanOrEqual(300);
    expect(items[0]!.creative).toMatchObject({ title: null, thumbnailUrl: null, callToAction: null });
    expect(items[1]!.creative).toBeNull();
  });
});

describe('fatigue on the ranked item', () => {
  const worn = { current: win({ frequency: 2.4, clicks: 150, purchases: 10, spend: 100 }), previous: win({ frequency: 1.5, clicks: 300, purchases: 10, spend: 60 }) };
  it('shows SIGNALS when frequency rose, click-through fell and cost per purchase rose', () => {
    const { items } = rankTopCreatives([ad(worn)], { limit: 10 });
    expect(items[0]!.fatigue).toMatchObject({ state: 'SIGNALS', reason: null });
  });
  it('is UNKNOWN, with the reason, where the platform reports no frequency', () => {
    const { items } = rankTopCreatives([ad({ current: win({ frequency: null }), previous: win({ frequency: null }) })], { limit: 10 });
    expect(items[0]!.fatigue).toMatchObject({ state: 'UNKNOWN', reason: 'NO_FREQUENCY' });
  });
  it('is UNKNOWN when the week before had too few impressions, and NONE when nothing worsened', () => {
    expect(rankTopCreatives([ad({ previous: win({ impressions: 100 }) })], { limit: 10 }).items[0]!.fatigue).toMatchObject({ state: 'UNKNOWN', reason: 'NOT_ENOUGH_IMPRESSIONS' });
    expect(rankTopCreatives([ad()], { limit: 10 }).items[0]!.fatigue.state).toBe('NONE');
  });
  it('is UNKNOWN for an ad that is a tiny share of the spend', () => {
    const big = ad({ adId: 'big', current: win({ spend: 10_000 }) });
    const small = ad({ adId: 'small', ...worn, current: { ...worn.current, spend: 10 } });
    const { items } = rankTopCreatives([big, small], { limit: 10 });
    expect(items.find((i) => i.adId === 'small')!.fatigue).toMatchObject({ state: 'UNKNOWN', reason: 'LOW_SPEND' });
  });
});

describe('creative fatigue thresholds (documented in docs/CREATIVES.md)', () => {
  it('are the documented numbers', () => {
    expect(CREATIVE_FATIGUE_THRESHOLDS).toEqual({ minImpressions: 2_000, minSpendShare: 0.02, frequencyRise: 0.2, ctrFall: 0.2, cpaRise: 0.15, roasFall: 0.2 });
  });
  // Values are chosen clear of the boundaries, so floating point cannot decide a test.
  const m = (o: Record<string, number | null> = {}) => ({ impressions: 20_000, spend: 100, frequency: 2, ctr: 0.04, cpa: 20, roas: 4, ...o });
  const worse = { frequency: 2.5, ctr: 0.03, cpa: 24, roas: 4 };
  it('fires when all three legs cross their thresholds and not when any one falls just short', () => {
    expect(creativeFatigueSignals(m(worse), m(), 0.2).state).toBe('SIGNALS');
    expect(creativeFatigueSignals(m({ ...worse, frequency: 2.38 }), m(), 0.2).state).toBe('NONE'); // +19%
    expect(creativeFatigueSignals(m({ ...worse, ctr: 0.0325 }), m(), 0.2).state).toBe('NONE'); // -18.75%
    expect(creativeFatigueSignals(m({ ...worse, cpa: 22.8 }), m(), 0.2).state).toBe('NONE'); // +14%
    // ROAS falling by 20% or more counts as the efficiency leg on its own.
    expect(creativeFatigueSignals(m({ frequency: 2.5, ctr: 0.03, cpa: 20, roas: 3 }), m(), 0.2).state).toBe('SIGNALS');
    expect(creativeFatigueSignals(m({ frequency: 2.5, ctr: 0.03, cpa: 20, roas: 3.3 }), m(), 0.2).state).toBe('NONE');
  });
  it('needs the minimum impressions in both periods and the minimum spend share', () => {
    expect(creativeFatigueSignals(m({ ...worse, impressions: 1_999 }), m(), 0.2)).toMatchObject({ state: 'UNKNOWN', reason: 'NOT_ENOUGH_IMPRESSIONS' });
    expect(creativeFatigueSignals(m(worse), m({ impressions: 1_999 }), 0.2)).toMatchObject({ state: 'UNKNOWN', reason: 'NOT_ENOUGH_IMPRESSIONS' });
    expect(creativeFatigueSignals(m(worse), m(), 0.019)).toMatchObject({ state: 'UNKNOWN', reason: 'LOW_SPEND' });
    expect(creativeFatigueSignals(m(worse), m(), 0.021).state).toBe('SIGNALS');
    expect(creativeFatigueSignals(m({ ...worse, spend: 0 }), m(), 0.5)).toMatchObject({ state: 'UNKNOWN', reason: 'LOW_SPEND' });
  });
  it('does not run for a provider that reports no frequency, and never reads a missing frequency as 0', () => {
    expect(creativeFatigueSignals(m({ ...worse, frequency: null }), m(), 0.2)).toMatchObject({ state: 'UNKNOWN', reason: 'NO_FREQUENCY' });
    expect(creativeFatigueSignals(m(worse), m({ frequency: null }), 0.2)).toMatchObject({ state: 'UNKNOWN', reason: 'NO_FREQUENCY' });
  });
  it('the finding rule is silent below the minimum spend share and fires above it', () => {
    const evidence = (spendShare: number) =>
      ({ entityId: 'e', externalEntityId: 'x', name: 'n', currency: 'EGP', spendShare, start: new Date('2026-09-01'), end: new Date('2026-09-07'), current: { ...m(worse), reach: null, clicks: 1, purchases: 1, purchaseValue: 1, cpc: 1, cpm: 1 }, comparison: { ...m(), reach: null, clicks: 1, purchases: 1, purchaseValue: 1, cpc: 1, cpm: 1 } }) as never;
    expect(rule(evidence(0.01))).toBeNull();
    expect(rule(evidence(0.2))).toMatchObject({ ruleId: 'creative_fatigue_symptoms' });
  });
});
