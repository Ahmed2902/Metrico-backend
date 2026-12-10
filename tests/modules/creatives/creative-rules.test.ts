import { describe, expect, it } from 'vitest';

import { buildCreativeReads, CHECKPOINT_LIMIT, type CreativeReadInput } from '../../../src/modules/creatives/creative-read-model.js';
import { creativeDrafts, CREATIVE_RULES_CONFIG } from '../../../src/modules/creatives/creative-rules.js';
import type { AdFacts } from '../../../src/modules/creatives/creative-analysis.js';
import { creative, week } from './creative-fixtures.js';

const window = { currentStart: new Date('2026-12-02T00:00:00Z'), currentEnd: new Date('2026-12-08T23:59:59Z'), comparisonStart: new Date('2026-11-25T00:00:00Z'), comparisonEnd: new Date('2026-12-01T23:59:59Z') };
const run = (inputs: CreativeReadInput[], extra: { stockBlocked?: Map<string, 'RUNS_OUT' | 'UNKNOWN'> } = {}) => creativeDrafts({ reads: buildCreativeReads(inputs), window, ...extra });
const ids = (inputs: CreativeReadInput[], extra = {}) => run(inputs, extra).map((d) => `${d.entityId}:${d.ruleId}`);

/** Three steady peers on the same product, platform and objective. The target is judged against their median. */
const peers = () => ['p-a', 'p-b', 'p-c'].map((creativeId) => creative({ creativeId, weeks: [week(), week(), week(), week()] }));
/** Weekly facts with a given hook rate (of 10,000 impressions), hold rate (of the hooks) and click count. */
const shaped = (hook: number, hold: number, linkClicks = 150, extra: Partial<AdFacts> = {}): AdFacts => {
  const hookViews = Math.round(10_000 * hook);
  return week({ linkClicks, clicks: linkClicks + 50, video: { plays: 4_000, hookViews, holdViews: Math.round(hookViews * hold) }, ...extra });
};
const target = (current: AdFacts, over: Partial<CreativeReadInput> = {}) => creative({ creativeId: 't', weeks: [week(), week(), week(), current], ...over });

describe('creative funnel rules: hook, body, call to action', () => {
  it('flags a weak hook against the peers on the same product, and says what it rests on', () => {
    const drafts = run([...peers(), target(shaped(0.15, 0.4))]);
    const draft = drafts.find((d) => d.entityId === 't');
    expect(draft?.ruleId).toBe('creative_hook_weak');
    expect(draft?.decision).toMatchObject({ action: 'FIX_CREATIVE' });
    expect(draft?.decision?.moneyAtStake?.state ?? 'UNKNOWN').toBe('UNKNOWN');
    expect(draft?.limitations.map((l) => l.message)).toContain(CHECKPOINT_LIMIT);
    expect(draft?.summary).toContain('15%');
    expect(draft?.summary).toContain('median of 3 comparable creatives');
    expect((draft?.evidence as { hook: { baselineKind: string } }).hook.baselineKind).toBe('PEERS');
  });

  it('flags a weak body only when the hook is fine, and a weak call to action only when the body is fine', () => {
    expect(ids([...peers(), target(shaped(0.3, 0.2))]).filter((i) => i.startsWith('t:'))).toEqual(['t:creative_body_weak']);
    expect(ids([...peers(), target(shaped(0.3, 0.4, 60))]).filter((i) => i.startsWith('t:'))).toEqual(['t:creative_cta_weak']);
    // A weak hook with a weak hold is judged at the hook only, never twice.
    expect(ids([...peers(), target(shaped(0.15, 0.2, 60))]).filter((i) => i.startsWith('t:'))).toEqual(['t:creative_hook_weak']);
  });

  it('names where the viewers leave, in seconds, when the length is known, and in shares when it is not', () => {
    const body = (length: number | null) => run([...peers(), target(shaped(0.3, 0.2), { videoLengthSeconds: length })]).find((d) => d.entityId === 't')!;
    expect(body(20).summary).toMatch(/between \d+s and \d+s/);
    expect(body(null).summary).toContain('stretch');
    expect((body(null).evidence as { largestDrop: { fromSeconds: number | null } }).largestDrop.fromSeconds).toBeNull();
  });

  it('judges an image on its click rate alone', () => {
    const noVideo = { plays: null, hookViews: null, holdViews: null, p25: null, p50: null, p75: null, p95: null, p100: null, avgWatchSecondsWeighted: null };
    const img = (id: string, linkClicks: number) => creative({ creativeId: id, hasVideo: false, weeks: [1, 2, 3, 4].map(() => week({ linkClicks, clicks: linkClicks, video: noVideo })) });
    const drafts = run([img('i-a', 150), img('i-b', 150), img('i-c', 150), img('i-t', 60)]);
    expect(drafts.map((d) => `${d.entityId}:${d.ruleId}`)).toEqual(['i-t:creative_cta_weak']);
    expect(drafts[0]?.limitations.map((l) => l.message)).not.toContain(CHECKPOINT_LIMIT);
  });

  it('does not fire when the creative is only a little below its baseline', () => {
    expect(ids([...peers(), target(shaped(0.25, 0.4))])).toEqual([]);
  });
});

describe('baselines and evidence', () => {
  it('falls back to the creative’s own earlier weeks when there are fewer than three peers', () => {
    const own = creative({ creativeId: 'solo', weeks: [shaped(0.3, 0.4), shaped(0.3, 0.4), shaped(0.31, 0.4), shaped(0.15, 0.4)] });
    const drafts = run([own, peers()[0]!, peers()[1]!]);
    const draft = drafts.find((d) => d.entityId === 'solo');
    expect(draft?.ruleId).toBe('creative_hook_weak');
    expect((draft?.evidence as { hook: { baselineKind: string; baselineSize: number } }).hook).toMatchObject({ baselineKind: 'OWN_HISTORY', baselineSize: 3 });
    expect(draft?.summary).toContain('its own earlier 3 weeks');
  });

  it('gives no finding when there are neither enough peers nor enough earlier weeks', () => {
    const young = creative({ creativeId: 'young', ageDays: 3, weeks: [week({ impressions: 200, video: { plays: 50 } }), week({ impressions: 300, video: { plays: 40 } }), week({ impressions: 400, video: { plays: 60 } }), shaped(0.1, 0.1)] });
    expect(ids([young])).toEqual([]);
  });

  it('does not count a peer on another product, platform or objective, or a peer with too few plays', () => {
    const other = [
      creative({ creativeId: 'x1', productId: 'other' }),
      creative({ creativeId: 'x2', objective: 'OUTCOME_TRAFFIC' }),
      creative({ creativeId: 'x3', provider: 'TIKTOK' }),
      creative({ creativeId: 'x4', weeks: [week(), week(), week(), week({ video: { plays: 20 } })] }),
    ];
    const solo = creative({ creativeId: 't', weeks: [shaped(0.3, 0.4), shaped(0.3, 0.4), shaped(0.3, 0.4), shaped(0.15, 0.4)] });
    const draft = run([...other, solo]).find((d) => d.entityId === 't');
    expect((draft?.evidence as { hook: { baselineKind: string } }).hook.baselineKind).toBe('OWN_HISTORY');
  });

  it('gives no finding for a creative with LOW evidence, however bad its rates look', () => {
    const few = creative({ creativeId: 'few', weeks: [week(), week(), week(), week({ impressions: 600, video: { plays: 150, hookViews: 5, holdViews: 1 } })] });
    expect(ids([...peers(), few]).filter((i) => i.startsWith('few:'))).toEqual([]);
    const fewPlays = creative({ creativeId: 'fewp', weeks: [week(), week(), week(), week({ video: { plays: 60, hookViews: 5, holdViews: 1 } })] });
    expect(ids([...peers(), fewPlays]).filter((i) => i.startsWith('fewp:'))).toEqual([]);
  });

  it('lowers confidence on MEDIUM evidence (video length unknown)', () => {
    const high = run([...peers(), target(shaped(0.15, 0.4))]).find((d) => d.entityId === 't')!;
    const medium = run([...peers(), target(shaped(0.15, 0.4), { videoLengthSeconds: null })]).find((d) => d.entityId === 't')!;
    expect(medium.confidenceScore).toBeLessThan(high.confidenceScore);
    expect(medium.evidenceQuality).toBe('MEDIUM');
  });
});

describe('creative_fatigue', () => {
  const fatigued = (frequencies: number[], click: number[], over: Partial<CreativeReadInput> = {}) =>
    creative({ creativeId: 'f', weeks: [week(), ...frequencies.map((f, i) => shaped(0.3, 0.4, click[i]!, { frequency: f }))], ...over });

  it('fires when frequency rises three weeks running while the click rate falls', () => {
    const drafts = run([fatigued([1.3, 1.6, 2.0], [150, 130, 90])]);
    const draft = drafts.find((d) => d.ruleId === 'creative_fatigue');
    expect(draft?.decision?.action).toBe('FIX_CREATIVE');
    expect(draft?.summary).toContain('1.3 → 1.6 → 2');
    expect(draft?.summary).toContain('click rate');
  });

  it('stays quiet when frequency is flat, when it is not rising each week, or when the click rate holds', () => {
    // A falling click rate alone may still be a weak call to action, but it is not fatigue.
    const fatigueIds = (c: CreativeReadInput) => ids([c]).filter((i) => i.endsWith(':creative_fatigue'));
    expect(fatigueIds(fatigued([1.5, 1.5, 1.5], [150, 130, 90]))).toEqual([]);
    expect(fatigueIds(fatigued([1.3, 1.9, 1.8], [150, 130, 90]))).toEqual([]);
    expect(fatigueIds(fatigued([1.3, 1.6, 2.0], [150, 150, 148]))).toEqual([]);
  });

  it('is not judged on a week with too few impressions', () => {
    const thin = creative({ creativeId: 'f', weeks: [week(), shaped(0.3, 0.4, 150, { frequency: 1.3 }), shaped(0.3, 0.4, 130, { frequency: 1.6 }), week({ impressions: 500, frequency: 2.4, linkClicks: 5 })] });
    expect(ids([thin])).toEqual([]);
  });
});

describe('fatigue and the funnel chain', () => {
  it('gives a worn-out creative one card, not a second one about its falling click rate', () => {
    const wornOut = creative({ creativeId: 'w', weeks: [week(), shaped(0.3, 0.4, 150, { frequency: 1.3 }), shaped(0.3, 0.4, 120, { frequency: 1.7 }), shaped(0.3, 0.4, 60, { frequency: 2.2 })] });
    expect(ids([...peers(), wornOut]).filter((i) => i.startsWith('w:'))).toEqual(['w:creative_fatigue']);
  });
});

describe('creative_spend_concentration', () => {
  it('fires for an old creative carrying most of the platform spend, but not a young one', () => {
    const big = (age: number | null) => [creative({ creativeId: 'big', ageDays: age, weeks: [week(), week(), week(), week({ spend: 400 })] }), creative({ creativeId: 'tiny', weeks: [week(), week(), week(), week({ spend: 50 })] })];
    expect(ids(big(30))).toContain('big:creative_spend_concentration');
    expect(ids(big(5))).not.toContain('big:creative_spend_concentration');
    expect(ids(big(null))).not.toContain('big:creative_spend_concentration');
    expect(ids(big(30))).not.toContain('tiny:creative_spend_concentration');
  });

  it('is not raised on top of a more specific problem with the same creative', () => {
    const weakAndBig = creative({ creativeId: 'big', weeks: [shaped(0.3, 0.4), shaped(0.3, 0.4), shaped(0.3, 0.4), shaped(0.12, 0.4, 150, { spend: 900 })] });
    expect(ids([weakAndBig, creative({ creativeId: 'tiny', weeks: [week(), week(), week(), week({ spend: 20 })] })]).filter((i) => i.startsWith('big:'))).toEqual(['big:creative_hook_weak']);
  });
});

describe('creative_winner_scale', () => {
  const strongTarget = (orders: number | null) => target(shaped(0.4, 0.45, 220), { creditedOrders: orders });

  it('fires for a creative that beats its baseline at every step with enough credited orders', () => {
    const draft = run([...peers(), strongTarget(12)]).find((d) => d.entityId === 't');
    expect(draft?.ruleId).toBe('creative_winner_scale');
    expect(draft?.decision?.action).toBe('SCALE');
  });

  it('needs the credited orders: fewer than the minimum, or none measured, gives nothing', () => {
    expect(ids([...peers(), strongTarget(CREATIVE_RULES_CONFIG.minCreditedOrdersForScale - 1)])).toEqual([]);
    expect(ids([...peers(), strongTarget(null)])).toEqual([]);
  });

  it('never scales a creative whose product would run out, and says so when the stock is unknown', () => {
    expect(ids([...peers(), strongTarget(12)], { stockBlocked: new Map([['t', 'RUNS_OUT' as const]]) })).toEqual([]);
    const unknown = run([...peers(), strongTarget(12)], { stockBlocked: new Map([['t', 'UNKNOWN' as const]]) }).find((d) => d.entityId === 't');
    expect(unknown?.ruleId).toBe('creative_winner_scale');
    expect(unknown?.limitations.map((l) => l.code)).toContain('STOCK_UNKNOWN');
  });
});
