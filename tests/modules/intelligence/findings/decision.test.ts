import { describe, expect, it } from 'vitest';

import { changeOf, decisionPrecedence, moneyRange, normaliseMoney, resolveDecision, resolveDecisionPrecedence, unknownMoney } from '../../../../src/modules/intelligence/findings/decision.js';
import type { FindingDecision, FindingDecisionAction } from '../../../../src/modules/intelligence/findings/decision.types.js';
import { buildDefaultFindingRegistry } from '../../../../src/modules/intelligence/findings/default-registry.js';
import { creativeFatigueRule } from '../../../../src/modules/intelligence/rules/intelligence.rules.js';
import type { CreativeEvidence, HistoricalMetrics, RecommendationDraft } from '../../../../src/modules/intelligence/intelligence.types.js';

const target = { type: 'CAMPAIGN', id: 'c1', name: 'Prospecting' };

describe('normaliseMoney (AHM-250)', () => {
  it('has no numbers when the amount is unknown', () => {
    const money = normaliseMoney(unknownMoney('Product cost is missing for 3 products.'), 'EGP');
    expect(money).toMatchObject({ low: null, expected: null, high: null, state: 'UNKNOWN', currency: 'EGP' });
    expect(money.basis).toContain('missing');
  });

  it('is UNKNOWN even when a rule passes numbers but no expected value', () => {
    expect(normaliseMoney({ low: 10, expected: null, high: 30, currency: 'USD', basis: 'x' }, null)).toMatchObject({ low: null, expected: null, high: null, state: 'UNKNOWN' });
  });

  it('orders the range and rounds to cents', () => {
    const money = normaliseMoney({ low: 300.123, expected: 200.456, high: 100.999, currency: 'USD', basis: 'x' }, null);
    expect(money).toMatchObject({ low: 101, expected: 200.46, high: 300.12, state: 'KNOWN' });
    expect(money.low! <= money.expected! && money.expected! <= money.high!).toBe(true);
  });

  it('falls back to the expected value, not a guess, for a missing end of the range', () => {
    expect(normaliseMoney({ low: null, expected: 50, high: null, currency: 'USD', basis: 'x' }, null)).toMatchObject({ low: 50, expected: 50, high: 50, state: 'KNOWN' });
  });

  it('keeps PARTIAL when a rule says an input was missing', () => {
    const money = normaliseMoney(moneyRange({ low: 10, expected: 20, high: 30, currency: 'USD', horizonDays: 7, basis: 'x', partial: true }), null);
    expect(money.state).toBe('PARTIAL');
    expect(money.horizonDays).toBe(7);
  });

  it('never treats NaN or Infinity as a number', () => {
    expect(normaliseMoney({ low: Number.NaN, expected: Number.POSITIVE_INFINITY, high: 1, currency: null, basis: 'x' }, null).state).toBe('UNKNOWN');
  });

  it('is UNKNOWN when the rule gives no money at all', () => {
    expect(normaliseMoney(undefined, 'USD')).toMatchObject({ state: 'UNKNOWN', expected: null });
    expect(normaliseMoney(null, 'USD').basis).toMatch(/No amount/);
  });
});

describe('changeOf', () => {
  it('works out the percent', () => {
    expect(changeOf({ metric: 'Daily budget', from: 50, to: 35, unit: 'CURRENCY', currency: 'USD' })).toEqual({ metric: 'Daily budget', from: 50, to: 35, percent: -0.3, unit: 'CURRENCY', currency: 'USD' });
  });
  it('leaves the percent null when a side is unknown or the start is zero', () => {
    expect(changeOf({ metric: 'x', from: null, to: 5, unit: 'NUMBER' }).percent).toBeNull();
    expect(changeOf({ metric: 'x', from: 0, to: 5, unit: 'NUMBER' }).percent).toBeNull();
  });
});

describe('resolveDecision', () => {
  it('defaults the target to the finding subject and fills every field', () => {
    const decision = resolveDecision({ action: 'CUT', moneyAtStake: moneyRange({ low: 100, expected: 210, high: 320, currency: 'EGP', horizonDays: 7, basis: 'Last 7 days at the current pace.' }) }, target, 'EGP');
    expect(decision).toMatchObject({ action: 'CUT', target, change: null, because: [], blockedBy: [], reviewAfterDays: null, alsoConsidered: [] });
    expect(decision.moneyAtStake).toMatchObject({ low: 100, expected: 210, high: 320, state: 'KNOWN', currency: 'EGP', horizonDays: 7 });
  });
});

const decision = (action: FindingDecisionAction, low: number | null, targetId = 'c1'): FindingDecision => ({
  action,
  target: { type: 'CAMPAIGN', id: targetId, name: 'Prospecting' },
  change: null,
  moneyAtStake: low === null ? normaliseMoney(unknownMoney('unknown'), null) : normaliseMoney({ low, expected: low + 10, high: low + 20, currency: 'USD', basis: 'x' }, null),
  because: [],
  blockedBy: [],
  reviewAfterDays: null,
  alsoConsidered: [],
});
const finding = (ruleId: string, d: FindingDecision | null) => ({ ruleId, subject: { type: 'CAMPAIGN', id: d?.target.id ?? 'c1' }, decision: d, why: `${ruleId} why` });

describe('resolveDecisionPrecedence', () => {
  it('orders the actions: tracking, costs, stock limit, hold, cut, scale', () => {
    const order: FindingDecisionAction[] = ['FIX_TRACKING', 'FILL_COSTS', 'RESTOCK', 'HOLD', 'FIX_CHECKOUT', 'FIX_LANDING', 'FIX_CREATIVE', 'CUT', 'SCALE'];
    expect(order.map(decisionPrecedence)).toEqual([...order.map(decisionPrecedence)].sort((a, b) => a - b));
    expect(decisionPrecedence('RESTOCK')).toBeLessThan(decisionPrecedence('CUT'));
    expect(decisionPrecedence('CUT')).toBeLessThan(decisionPrecedence('SCALE'));
  });

  it('keeps one decision per entity and notes the others on the winner', () => {
    const result = resolveDecisionPrecedence([finding('ads_headroom', decision('SCALE', 400)), finding('stock_run_out', decision('RESTOCK', 50)), finding('ads_below', decision('CUT', 90))]);
    const [scale, restock, cut] = result;
    expect(restock!.decision?.action).toBe('RESTOCK');
    expect(restock!.decision?.alsoConsidered.map((a) => a.action).sort()).toEqual(['CUT', 'SCALE']);
    expect(restock!.decision?.alsoConsidered.find((a) => a.action === 'CUT')).toMatchObject({ ruleId: 'ads_below', summary: 'ads_below why' });
    // The losers stay as findings, only their decision is removed.
    expect(scale!.decision).toBeNull();
    expect(cut!.decision).toBeNull();
    expect(result).toHaveLength(3);
  });

  it('never leaves SCALE and RESTOCK both standing on one campaign', () => {
    const result = resolveDecisionPrecedence([finding('a', decision('SCALE', 100)), finding('b', decision('RESTOCK', 10))]);
    expect(result.filter((f) => f.decision).map((f) => f.decision!.action)).toEqual(['RESTOCK']);
  });

  it('lets a hold beat a cut', () => {
    const result = resolveDecisionPrecedence([finding('cut', decision('CUT', 500)), finding('hold', decision('HOLD', null))]);
    expect(result.find((f) => f.decision)?.decision?.action).toBe('HOLD');
  });

  it('breaks a tie on the larger conservative amount, then on arrival order', () => {
    const byMoney = resolveDecisionPrecedence([finding('small', decision('CUT', 10)), finding('big', decision('CUT', 90))]);
    expect(byMoney.find((f) => f.decision)?.ruleId).toBe('big');
    const known = resolveDecisionPrecedence([finding('unknown', decision('CUT', null)), finding('known', decision('CUT', 10))]);
    expect(known.find((f) => f.decision)?.ruleId).toBe('known');
    const byOrder = resolveDecisionPrecedence([finding('first', decision('CUT', null)), finding('second', decision('CUT', null))]);
    expect(byOrder.find((f) => f.decision)?.ruleId).toBe('first');
  });

  it('does not touch different entities or findings without a decision', () => {
    const input = [finding('a', decision('CUT', 10, 'c1')), finding('b', decision('CUT', 20, 'c2')), finding('plain', null)];
    const result = resolveDecisionPrecedence(input);
    expect(result.map((f) => f.decision?.action ?? null)).toEqual(['CUT', 'CUT', null]);
    expect(result[0]!.decision?.alsoConsidered).toEqual([]);
  });
});

describe('decision on a Finding (AHM-250)', () => {
  const registry = buildDefaultFindingRegistry();
  const start = new Date('2026-08-17T00:00:00.000Z');
  const end = new Date('2026-08-23T00:00:00.000Z');
  const context = { storeId: '11111111-1111-4111-8111-111111111111', now: new Date('2026-08-24T03:00:00.000Z'), courierMode: 'none' as const };
  const metrics = (o: Partial<HistoricalMetrics> = {}): HistoricalMetrics => ({ spend: 1_000, impressions: 20_000, reach: 12_000, clicks: 600, purchases: 40, purchaseValue: 4_000, roas: 4, cpa: 25, ctr: 0.03, cpc: 1.67, cpm: 50, frequency: 1.7, ...o });
  const creative = (o: Partial<CreativeEvidence> = {}): CreativeEvidence => ({ entityId: 'creative-local', externalEntityId: 'creative-meta', name: 'UGC 1', currency: 'USD', spendShare: 0.25, start, end, current: metrics(), comparison: metrics(), ...o });

  const draftFor = () => {
    const draft = creativeFatigueRule(creative({ current: metrics({ frequency: 2.4, ctr: 0.02, cpa: 32, roas: 3.1 }), comparison: metrics({ frequency: 1.7, ctr: 0.03, cpa: 25, roas: 4 }) }));
    if (!draft) throw new Error('fixture should produce a draft');
    return draft;
  };

  it('gives the creative fatigue rule a FIX_CREATIVE decision on its creative, keeping its key (AHM-263)', () => {
    const finding = registry.toFinding(draftFor(), context)!;
    expect(finding.ruleId).toBe('creative_fatigue_symptoms');
    expect(finding.decision).toMatchObject({ action: 'FIX_CREATIVE', target: { type: 'CREATIVE', id: 'creative-local' }, moneyAtStake: { state: 'UNKNOWN' } });
  });

  it('has decision null and unknown impact for a rule that gives no decision', () => {
    const { decision: _decision, ...withoutDecision } = draftFor();
    const finding = registry.toFinding(withoutDecision, context)!;
    expect(finding.decision).toBeNull();
    expect(finding.impact).toMatchObject({ amount: null, state: 'UNKNOWN' });
  });

  it('carries the decision and mirrors the expected amount into impact', () => {
    const draft: RecommendationDraft = { ...draftFor(), decision: { action: 'CUT', change: changeOf({ metric: 'Daily budget', from: 50, to: 35, unit: 'CURRENCY', currency: 'USD' }), moneyAtStake: moneyRange({ low: 80, expected: 120, high: 160, currency: 'USD', horizonDays: 7, basis: 'Seven days at the current pace.' }), reviewAfterDays: 7 } };
    const finding = registry.toFinding(draft, { ...context, names: new Map([['CREATIVE:creative-local', 'UGC 1']]) })!;
    expect(finding.decision).toMatchObject({ action: 'CUT', target: { type: 'CREATIVE', name: 'UGC 1' }, reviewAfterDays: 7 });
    expect(finding.decision?.change).toMatchObject({ from: 50, to: 35, percent: -0.3 });
    expect(finding.impact).toMatchObject({ amount: 120, currency: 'USD', state: 'KNOWN' });
  });

  it('keeps impact UNKNOWN when the decision could not be priced', () => {
    const draft: RecommendationDraft = { ...draftFor(), decision: { action: 'FILL_COSTS', moneyAtStake: unknownMoney('Product cost is missing for 2 products.'), blockedBy: [{ code: 'COST_MISSING', message: 'Product cost is missing for 2 products.' }] } };
    const finding = registry.toFinding(draft, context)!;
    expect(finding.decision?.moneyAtStake).toMatchObject({ state: 'UNKNOWN', expected: null });
    expect(finding.decision?.blockedBy).toHaveLength(1);
    expect(finding.impact).toMatchObject({ amount: null, state: 'UNKNOWN' });
  });
});
