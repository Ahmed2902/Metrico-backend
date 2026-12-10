import type { AdFacts } from '../../../src/modules/creatives/creative-analysis.js';
import type { CreativeReadInput } from '../../../src/modules/creatives/creative-read-model.js';

type FactsOverride = Partial<Omit<AdFacts, 'video'>> & { video?: Partial<AdFacts['video']> };

/** A week of a Meta video creative. 10,000 impressions, 30% hook, 40% hold unless told otherwise. */
export function week(overrides: FactsOverride = {}): AdFacts {
  const { video, ...rest } = overrides;
  return {
    days: 7,
    spend: 100,
    impressions: 10_000,
    clicks: 200,
    frequency: 1.5,
    linkClicks: 150,
    landingPageViews: 120,
    addToCart: 30,
    initiateCheckout: 15,
    purchases: 6,
    purchaseValue: 300,
    video: { plays: 4_000, hookViews: 3_000, holdViews: 1_200, p25: 2_400, p50: 1_800, p75: 1_400, p95: 1_000, p100: 900, avgWatchSecondsWeighted: { seconds: 4_000 * 9, plays: 4_000 }, ...video },
    ...rest,
  };
}

export function creative(overrides: Partial<CreativeReadInput> & { weeks?: AdFacts[] } = {}): CreativeReadInput {
  const weeks = overrides.weeks ?? [week(), week(), week(), week()];
  return {
    creativeId: 'c1',
    provider: 'META',
    name: 'Hero video',
    title: null,
    thumbnailUrl: null,
    imageUrl: null,
    hasVideo: true,
    videoLengthSeconds: 20,
    ageDays: 40,
    productId: 'p1',
    objective: 'OUTCOME_SALES',
    adIds: ['ad1'],
    campaignIds: ['cmp1'],
    currency: 'USD',
    creditedOrders: 12,
    weekStarts: ['2026-11-18', '2026-11-25', '2026-12-02', '2026-12-09'].slice(0, weeks.length),
    ...overrides,
    weeks,
  };
}
