import { describe, expect, it } from 'vitest';

import { rankFindings, rankOne, type RankGoals } from '../../../src/modules/business-knowledge/advisor-feed.ranking.js';
import type { StoredFinding } from '../../../src/modules/intelligence/index.js';

const noGoals: RankGoals = { targetMarginPercent: null, targetCostPerOrder: null, targetRoas: null, monthlyRevenueTarget: null };

function finding(overrides: Partial<StoredFinding> & { evidence?: StoredFinding['evidence'] } = {}): StoredFinding {
  return {
    id: 'fnd_' + '0'.repeat(32), area: 'ADS', ruleId: 'campaign_efficiency_deterioration', ruleVersion: '2', category: 'CAMPAIGN_EFFICIENCY', severity: 'MEDIUM',
    subject: { type: 'CAMPAIGN', id: 'c1', name: 'Prospecting' }, title: 't', why: 'w', impact: { amount: null, currency: 'EGP', state: 'UNKNOWN', score: 0.4 },
    confidence: { level: 'HIGH', score: 0.8, limitations: [] }, evidence: [], nextCheck: 'n',
    freshness: { observationStart: '2026-12-01T00:00:00.000Z', observationEnd: '2026-12-07T00:00:00.000Z', comparisonStart: null, comparisonEnd: null, evaluatedAt: '2026-12-08T00:00:00.000Z' },
    courierMode: 'none', firstSeenAt: '2026-12-08T00:00:00.000Z', lastSeenAt: '2026-12-08T00:00:00.000Z', status: 'ACTIVE', clearedAt: null, userStatus: 'NEW', dismissReason: null, statusNote: null, snoozedUntil: null, statusChangedAt: null, statusChangedByUserId: null,
    ...overrides,
  };
}
const item = (key: string, value: number | null, state: 'KNOWN' | 'UNKNOWN' = 'KNOWN') => ({ key, label: key, value, unit: 'NUMBER' as const, state, source: 's' });

describe('Advisor feed ranking (AHM-176)', () => {
  it('ranks by impact, then confidence, when no goal is set', () => {
    const a = finding({ id: 'fnd_a', impact: { amount: null, currency: 'EGP', state: 'UNKNOWN', score: 0.5 }, confidence: { level: 'LOW', score: 0.5, limitations: [] } });
    const b = finding({ id: 'fnd_b', impact: { amount: null, currency: 'EGP', state: 'UNKNOWN', score: 0.5 }, confidence: { level: 'HIGH', score: 0.9, limitations: [] } });
    const c = finding({ id: 'fnd_c', impact: { amount: null, currency: 'EGP', state: 'UNKNOWN', score: 0.7 } });
    expect(rankFindings([a, b, c], null, 'EGP').map((r) => r.finding.id)).toEqual(['fnd_c', 'fnd_b', 'fnd_a']);
    expect(rankFindings([a, b, c], noGoals, 'EGP').every((r) => r.rank.boost === 0 && r.rank.reasons.length === 0)).toBe(true);
  });

  it('falls back to impact when goals are set but nothing applies', () => {
    const f = finding({ evidence: [item('current.roas', 4)] });
    const rank = rankOne(f, { ...noGoals, targetRoas: 3 }, 'EGP');
    expect(rank).toMatchObject({ impactScore: 0.4, boost: 0, score: 0.4, reasons: [] });
  });

  it('raises a finding whose ROAS is below the target, and says why', () => {
    const f = finding({ evidence: [item('current.roas', 2.4)] });
    const rank = rankOne(f, { ...noGoals, targetRoas: 3 }, 'EGP');
    expect(rank.boost).toBe(0.25);
    expect(rank.score).toBeCloseTo(0.65);
    expect(rank.reasons).toMatchObject([{ code: 'ROAS_BELOW_TARGET', message: 'ROAS 2.4 is below your target of 3' }]);
  });

  it('lets a goal change the order', () => {
    const roasLow = finding({ id: 'fnd_low', impact: { amount: null, currency: 'EGP', state: 'UNKNOWN', score: 0.3 }, evidence: [item('current.roas', 1.5)] });
    const bigger = finding({ id: 'fnd_big', impact: { amount: null, currency: 'EGP', state: 'UNKNOWN', score: 0.5 }, evidence: [item('current.roas', 5)] });
    expect(rankFindings([roasLow, bigger], null, 'EGP').map((r) => r.finding.id)).toEqual(['fnd_big', 'fnd_low']);
    expect(rankFindings([roasLow, bigger], { ...noGoals, targetRoas: 3 }, 'EGP').map((r) => r.finding.id)).toEqual(['fnd_low', 'fnd_big']);
  });

  it('never boosts on an unknown value', () => {
    const f = finding({ evidence: [item('current.roas', null, 'UNKNOWN'), item('current.cpa', null, 'UNKNOWN')] });
    expect(rankOne(f, { ...noGoals, targetRoas: 3, targetCostPerOrder: 50 }, 'EGP').boost).toBe(0);
  });

  it('compares cost per order only in the store currency', () => {
    const same = finding({ evidence: [item('current.cpa', 80)] });
    const other = finding({ evidence: [item('current.cpa', 80)], impact: { amount: null, currency: 'USD', state: 'UNKNOWN', score: 0.4 } });
    const goals = { ...noGoals, targetCostPerOrder: 50 };
    expect(rankOne(same, goals, 'EGP').reasons[0]?.code).toBe('COST_PER_ORDER_ABOVE_TARGET');
    expect(rankOne(other, goals, 'EGP').reasons).toEqual([]);
  });

  it('raises margin-trap findings when a margin target is set', () => {
    const f = finding({ ruleId: 'provider_roas_margin_trap', area: 'PRODUCTS' });
    expect(rankOne(f, { ...noGoals, targetMarginPercent: 30 }, 'EGP').reasons[0]).toMatchObject({ code: 'MARGIN_BELOW_TARGET', boost: 0.3 });
    expect(rankOne(f, noGoals, 'EGP').boost).toBe(0);
  });

  it('caps the boost and the score', () => {
    const f = finding({ ruleId: 'provider_roas_margin_trap', impact: { amount: null, currency: 'EGP', state: 'UNKNOWN', score: 0.9 }, evidence: [item('current.roas', 1), item('current.cpa', 99)] });
    const rank = rankOne(f, { targetMarginPercent: 30, targetCostPerOrder: 50, targetRoas: 3, monthlyRevenueTarget: null }, 'EGP');
    expect(rank.boost).toBe(0.4);
    expect(rank.score).toBe(1);
    expect(rank.reasons).toHaveLength(3);
  });

  it('uses the targets on the ad decisions too: the return and the cost per order Metrico credits', () => {
    const f = finding({ ruleId: 'ads_below_break_even', evidence: [item('current.spend', 1000), item('current.creditedOrders', 5), item('current.creditedRoas', 1.2)] });
    expect(rankOne(f, { ...noGoals, targetRoas: 2, targetCostPerOrder: 150 }, 'EGP').reasons.map((r) => r.message)).toEqual(['ROAS 1.2 is below your target of 2', 'Cost per order 200 EGP is above your target of 150 EGP']);
    const none = finding({ evidence: [item('current.spend', 1000), item('current.creditedOrders', 0)] });
    expect(rankOne(none, { ...noGoals, targetCostPerOrder: 150 }, 'EGP').reasons).toEqual([]);
  });

  it('puts a hero product before an equal one', () => {
    const [a, b] = ['a', 'b'].map((id) => finding({ id: `fnd_${id}`, area: 'PRODUCTS', subject: { type: 'VARIANT', id, name: id } }));
    expect(rankFindings([a!, b!], null, 'EGP', new Set(['b'])).map((r) => [r.finding.id, r.rank.reasons[0]?.code])).toEqual([['fnd_b', 'HERO_PRODUCT'], ['fnd_a', undefined]]);
  });
});
