import { describe, expect, it } from 'vitest';
import type { BreakEven } from '../../../src/modules/business-performance/index.js';
import type { LtvAdjusted } from '../../../src/modules/customers/index.js';
import { adsDecisionDrafts, becauseCustomers, type CampaignDecisionInput, type DecisionWindow } from '../../../src/modules/ads/ads-decisions.js';
import { lowRetentionDraft } from '../../../src/modules/ads/campaign-retention-rules.js';
import { resolveDecisionPrecedence } from '../../../src/modules/intelligence/index.js';

const now = new Date('2026-12-09T09:00:00Z');
const window: DecisionWindow = { now, currentStart: new Date('2026-12-02T00:00:00Z'), currentEnd: new Date('2026-12-08T23:59:59Z'), previousStart: new Date('2026-11-25T00:00:00Z'), previousEnd: new Date('2026-12-01T23:59:59Z') };
const trust = (roas: number, orders: number) => ({ state: 'KNOWN' as const, orders, roas, orderValueRoas: roas * 1.2, providerRoas: roas * 1.3, roasGap: 0.08, note: '' });
const week = (spend: number, roas: number, orders: number) => ({ from: '2026-12-02', to: '2026-12-08', spend, impressions: 50_000, providerRoas: roas, providerConversions: orders, attributed: trust(roas, orders) });
const be: BreakEven = { roas: 2, cpa: 20, marginRatio: 0.5, state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 2, missing: [], basis: 'test' };
const ltv = (over: Partial<LtvAdjusted> = {}): LtvAdjusted => ({
  state: 'READY', horizonDays: 60, customers: 80, repeatRate: 0.08, storeRepeatRate: 0.25, repeatRateVsStore: -0.68, firstOrderContributionPerCustomer: 40, repeatContributionPerCustomer: 3,
  storeRepeatContributionPerCustomer: 9, newCustomersLast30Days: 50, contributionState: 'KNOWN', acquisitionCostPerCustomer: 60, paybackDays: null, paybackState: 'BEYOND_HORIZON', note: '', ...over,
});
const campaign = (over: Partial<CampaignDecisionInput> = {}): CampaignDecisionInput => ({
  id: 'c1', providerEntityId: 'p1', name: 'Spring sale', provider: 'META', currency: 'EGP', storeCurrency: 'EGP', budget: { amount: 1000, mode: 'DAILY' }, lastEditedAt: null,
  current: week(7000, 1.2, 40), previous: week(7000, 1.3, 42), breakEven: be, spendShare: 0.5, ltv: ltv(), ...over,
});

describe('customers_campaign_low_retention', () => {
  it('holds new budget when the customers a campaign wins reorder far less than the store’s, with the repeat money they lack', () => {
    const draft = lowRetentionDraft(campaign(), window)!;
    expect(draft.ruleId).toBe('customers_campaign_low_retention');
    expect(draft.decision).toMatchObject({ action: 'HOLD', target: { type: 'CAMPAIGN_CUSTOMERS', id: 'c1', name: 'Spring sale' } });
    // (9 − 3) per customer × 50 customers won in the last 30 days
    expect(draft.decision!.moneyAtStake).toMatchObject({ state: 'KNOWN', expected: 300, low: 150, currency: 'EGP', horizonDays: 60 });
    expect(draft.decision!.because![0]).toMatchObject({ domain: 'CUSTOMERS' });
  });

  it.each([
    ['no LTV line', campaign({ ltv: null })],
    ['not captured', campaign({ ltv: ltv({ state: 'NOT_CAPTURED', repeatRate: null }) })],
    ['sample too small', campaign({ ltv: ltv({ state: 'TOO_SMALL', repeatRate: null }) })],
    ['no store baseline', campaign({ ltv: ltv({ storeRepeatRate: null, repeatRateVsStore: null }) })],
    ['only a little under the store', campaign({ ltv: ltv({ repeatRate: 0.2 }) })],
    ['under in share but not in points', campaign({ ltv: ltv({ repeatRate: 0.02, storeRepeatRate: 0.06 }) })],
    ['campaign not spending', campaign({ current: week(0, 0, 0) })],
  ])('is silent with %s', (_name, input) => {
    expect(lowRetentionDraft(input, window)).toBeNull();
  });

  it('leaves money Unknown when the repeat contribution is not known, instead of guessing', () => {
    const draft = lowRetentionDraft(campaign({ ltv: ltv({ repeatContributionPerCustomer: null }) }), window)!;
    expect(draft.decision!.moneyAtStake!.state).toBe('UNKNOWN');
  });

  it('does not take over the campaign: a cut on the same campaign still wins, because the target is its customers', () => {
    const found = adsDecisionDrafts(campaign(), window).find((d) => d.decision?.action === 'CUT')!;
    const cut = { ...found, decision: { ...found.decision!, target: { type: 'CAMPAIGN', id: 'c1', name: 'Spring sale' } } };
    const hold = lowRetentionDraft(campaign(), window)!;
    const resolved = resolveDecisionPrecedence([hold, cut] as never);
    expect(resolved.filter((d) => d.decision).map((d) => d.decision!.action).sort()).toEqual(['CUT', 'HOLD']);
  });
});

describe('the LTV line on a cut or a scale', () => {
  it('adds a customers reason with the numbers, and changes nothing else about the decision', () => {
    const withLtv = adsDecisionDrafts(campaign(), window).find((d) => d.decision?.action === 'CUT')!;
    const without = adsDecisionDrafts(campaign({ ltv: null }), window).find((d) => d.decision?.action === 'CUT')!;
    expect(withLtv.decision!.because!.map((b) => b.domain)).toContain('CUSTOMERS');
    expect(without.decision!.because!.map((b) => b.domain)).not.toContain('CUSTOMERS');
    // Same rule, action, change, money, severity and evidence: the headline numbers do not move.
    expect(withLtv.ruleId).toBe(without.ruleId);
    expect(withLtv.decision!.change).toEqual(without.decision!.change);
    expect(withLtv.decision!.moneyAtStake).toEqual(without.decision!.moneyAtStake);
    expect(withLtv.severity).toBe(without.severity);
    expect(withLtv.evidence).toEqual(without.evidence);
    expect(withLtv.title).toBe(without.title);
  });

  it('a strong retention line does not turn a loss into no cut', () => {
    const strong = campaign({ ltv: ltv({ repeatRate: 0.4, storeRepeatRate: 0.25, repeatRateVsStore: 0.6, paybackDays: 62, paybackState: 'WITHIN_HORIZON' }) });
    const cut = adsDecisionDrafts(strong, window).find((d) => d.decision?.action === 'CUT');
    expect(cut).toBeDefined();
    expect(becauseCustomers(strong)[0]!.summary).toContain('paying back its cost per customer in about 62 days');
    expect(becauseCustomers(strong)[0]!.summary).toContain('First-order break-even stays the headline');
  });

  it('says nothing about customers when the line is not READY', () => {
    expect(becauseCustomers(campaign({ ltv: ltv({ state: 'TOO_SMALL', repeatRate: null }) }))).toEqual([]);
    expect(becauseCustomers(campaign({ ltv: undefined }))).toEqual([]);
  });
});
