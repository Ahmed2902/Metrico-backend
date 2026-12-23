import { describe, expect, it } from 'vitest';

import { applyGuardrailLimits, GUARDRAIL_RANK_FACTOR } from '../../../src/modules/ads/ads-decision-guardrails.js';
import { belowBreakEvenDraft, headroomDraft, type AdsWeek, type CampaignDecisionInput, type DecisionWindow } from '../../../src/modules/ads/ads-decisions.js';
import { NO_LIMITS } from '../../../src/modules/business-performance/index.js';

const window: DecisionWindow = {
  now: new Date('2026-12-09T09:00:00Z'),
  currentStart: new Date('2026-12-02T00:00:00Z'),
  currentEnd: new Date('2026-12-08T23:59:59Z'),
  previousStart: new Date('2026-11-25T00:00:00Z'),
  previousEnd: new Date('2026-12-01T23:59:59Z'),
};
const week = (roas: number): AdsWeek => ({
  from: '2026-12-02', to: '2026-12-08', spend: 7000, impressions: 50_000, providerRoas: roas, providerConversions: 60,
  attributed: { state: 'KNOWN', orders: 60, roas, orderValueRoas: roas * 1.2, providerRoas: roas * 1.3, roasGap: 0.08, note: '' },
});
const campaign = (roas: number): CampaignDecisionInput => ({
  id: 'c1', providerEntityId: 'p1', name: 'Spring sale', provider: 'META', currency: 'EGP', storeCurrency: 'EGP',
  budget: { amount: 1000, mode: 'DAILY' }, lastEditedAt: null, current: week(roas), previous: week(roas),
  breakEven: { roas: 2, cpa: 20, marginRatio: 0.5, state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 2, missing: [], basis: 'test' }, spendShare: 0.5,
});
// The campaign spends 1000 a day of 2000 in total; TikTok has the other 1000.
const spend = { total: 2000, byProvider: { META: 1000, TIKTOK: 1000 } };
const scale = headroomDraft(campaign(4), window)!;

describe('SCALE decisions against the merchant’s limits (AHM-292)', () => {
  const raise = Number((scale.evidence as { raiseShare: number }).raiseShare);

  it('flags a raise that would break the daily limit and lowers its rank', () => {
    const flagged = applyGuardrailLimits(scale, campaign(4), { ...NO_LIMITS, maxDailyAdSpend: 2_050 }, spend);
    expect(flagged.limitations.map((l) => l.code)).toContain('GUARDRAIL_DAILY_SPEND');
    expect(flagged.summary).toContain(`about ${2000 + 1000 * raise} EGP a day, over your limit of 2050 EGP`);
    expect(flagged.impactScore).toBeCloseTo(scale.impactScore * GUARDRAIL_RANK_FACTOR);
    expect(flagged.urgencyScore).toBeCloseTo(scale.urgencyScore * GUARDRAIL_RANK_FACTOR);
    expect(flagged.decision?.action).toBe('SCALE');
  });

  it('leaves the decision alone when the raise fits, or no limit is set', () => {
    expect(applyGuardrailLimits(scale, campaign(4), { ...NO_LIMITS, maxDailyAdSpend: 5_000, maxCampaignSpendSharePercent: 90 }, spend)).toBe(scale);
    expect(applyGuardrailLimits(scale, campaign(4), NO_LIMITS, spend)).toBe(scale);
  });

  it('checks the campaign’s own channel, not another one', () => {
    const codes = (limits: object) => applyGuardrailLimits(scale, campaign(4), { ...NO_LIMITS, ...limits }, spend).limitations.map((l) => l.code);
    expect(codes({ maxDailyAdSpendMeta: 1_010 })).toContain('GUARDRAIL_CHANNEL_SPEND');
    expect(codes({ maxDailyAdSpendTiktok: 10 })).not.toContain('GUARDRAIL_CHANNEL_SPEND');
    expect(codes({ maxCampaignSpendSharePercent: 50 })).toContain('GUARDRAIL_CAMPAIGN_SHARE');
  });

  it('never touches a cut', () => {
    const cut = belowBreakEvenDraft(campaign(1.2), window)!;
    expect(applyGuardrailLimits(cut, campaign(1.2), { ...NO_LIMITS, maxDailyAdSpend: 1 }, spend)).toBe(cut);
  });
});
