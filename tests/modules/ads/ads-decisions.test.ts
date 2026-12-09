import { describe, expect, it } from 'vitest';
import type { BreakEven } from '../../../src/modules/business-performance/index.js';
import {
  adsDecisionDrafts,
  belowBreakEvenDraft,
  cutShare,
  fillInputsDraft,
  headroomDraft,
  spendWithoutPurchasesDraft,
  type AdsWeek,
  type CampaignDecisionInput,
  type DecisionWindow,
} from '../../../src/modules/ads/ads-decisions.js';
import type { AttributedTrust } from '../../../src/modules/ads/break-even.service.js';

const now = new Date('2026-12-09T09:00:00Z');
const window: DecisionWindow = {
  now,
  currentStart: new Date('2026-12-02T00:00:00Z'),
  currentEnd: new Date('2026-12-08T23:59:59Z'),
  previousStart: new Date('2026-11-25T00:00:00Z'),
  previousEnd: new Date('2026-12-01T23:59:59Z'),
};

const trust = (roas: number | null, orders: number | null, over: Partial<AttributedTrust> = {}): AttributedTrust => ({
  state: 'KNOWN', orders, roas, orderValueRoas: roas === null ? null : roas * 1.2, providerRoas: roas === null ? null : roas * 1.3, roasGap: 0.08, note: '', ...over,
});
const weekOf = (spend: number, roas: number | null, orders: number | null, over: Partial<AdsWeek> = {}): AdsWeek => ({
  from: '2026-12-02', to: '2026-12-08', spend, impressions: 50_000, providerRoas: roas, providerConversions: orders, attributed: trust(roas, orders), ...over,
});
const knownBreakEven = (over: Partial<BreakEven> = {}): BreakEven => ({
  roas: 2, cpa: 20, marginRatio: 0.5, state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 2, missing: [], basis: 'test', ...over,
});
const campaign = (over: Partial<CampaignDecisionInput> = {}): CampaignDecisionInput => ({
  id: 'c1', providerEntityId: 'p1', name: 'Spring sale', provider: 'META', currency: 'EGP', storeCurrency: 'EGP',
  budget: { amount: 1000, mode: 'DAILY' }, lastEditedAt: null,
  current: weekOf(7000, 1.2, 40), previous: weekOf(7000, 1.3, 42), breakEven: knownBreakEven(), spendShare: 0.5, ...over,
});

describe('belowBreakEvenDraft', () => {
  it('cuts when both weeks are well under break-even, with the loss as money at stake', () => {
    const draft = belowBreakEvenDraft(campaign(), window)!;
    expect(draft.ruleId).toBe('ads_below_break_even');
    expect(draft.decision.action).toBe('CUT');
    // shortfall = 1 - 1.2/2 = 0.4 → cut 40% of a 1000 daily budget
    expect(draft.decision.change).toMatchObject({ metric: 'Daily budget', from: 1000, to: 600 });
    expect(draft.decision.moneyAtStake?.state).not.toBe('UNKNOWN');
    expect(draft.decision.moneyAtStake?.expected).toBeCloseTo(7000 * (1 - 1.2 / 2) * 0.4, 0);
  });

  it.each([
    ['only one week is under', campaign({ previous: weekOf(7000, 2.4, 80) })],
    ['within 10% tolerance', campaign({ current: weekOf(7000, 1.85, 40), previous: weekOf(7000, 1.85, 40) })],
    ['edited two days ago', campaign({ lastEditedAt: new Date(now.getTime() - 2 * 86_400_000) })],
    ['under 1000 impressions', campaign({ current: weekOf(7000, 1.2, 40, { impressions: 900 }) })],
    ['spend under 2x break-even CPA', campaign({ current: weekOf(30, 1.2, 1), previous: weekOf(7000, 1.3, 42) })],
    ['no spend the week before (not live 8 days)', campaign({ previous: weekOf(0, null, 0) })],
    ['break-even unknown', campaign({ breakEven: knownBreakEven({ state: 'UNKNOWN', roas: null, cpa: null, marginRatio: null }) })],
    ['credited result unknown', campaign({ current: weekOf(7000, null, null, { attributed: trust(null, null, { state: 'UNKNOWN' }) }) })],
    ['ad account currency differs from the store', campaign({ currency: 'USD' })],
  ])('does not fire when %s', (_name, input) => {
    expect(belowBreakEvenDraft(input, window)).toBeNull();
  });

  it('pauses, not trims, when the products can never break even', () => {
    const draft = belowBreakEvenDraft(campaign({ breakEven: knownBreakEven({ roas: null, cpa: null, neverBreaksEven: true, marginRatio: 0.05 }) }), window)!;
    expect(draft.decision.change).toMatchObject({ to: 0 });
    expect(draft.severity).toBe('CRITICAL');
  });

  it('lowers confidence and says so when the platform reports far more than Metrico can credit', () => {
    const gap = trust(1.2, 40, { roasGap: 0.6 });
    const draft = belowBreakEvenDraft(campaign({ current: weekOf(7000, 1.2, 40, { attributed: gap }) }), window)!;
    expect(draft.limitations?.some((l) => l.code === 'PROVIDER_ROAS_GAP')).toBe(true);
    expect(draft.confidenceScore).toBeLessThan(belowBreakEvenDraft(campaign(), window)!.confidenceScore!);
  });
});

describe('courier returns in an ad decision (AHM-266)', () => {
  const withTrust = (over: Partial<AttributedTrust>) => campaign({ current: weekOf(7000, 1.2, 40, { attributed: trust(1.2, 40, over) }) });

  it('says how many credited orders the courier brought back, once they are a material share', () => {
    const draft = belowBreakEvenDraft(withTrust({ returnedOrders: 10 }), window)!;
    const note = draft.limitations?.find((l) => l.code === 'COURIER_RETURNS_EXCLUDED');
    expect(note?.message).toContain('10 of the 50 orders');
    expect(draft.confidenceScore).toBe(belowBreakEvenDraft(campaign(), window)!.confidenceScore);
  });

  it('stays quiet about a few returns', () => {
    const draft = belowBreakEvenDraft(withTrust({ returnedOrders: 2 }), window)!;
    expect(draft.limitations?.some((l) => l.code === 'COURIER_RETURNS_EXCLUDED')).toBe(false);
  });

  it('lowers confidence and says so when many counted orders are still with the courier', () => {
    const draft = belowBreakEvenDraft(withTrust({ stillMovingShare: 0.35 }), window)!;
    expect(draft.limitations?.find((l) => l.code === 'COURIER_OUTCOME_NOT_FINAL')?.message).toContain('35%');
    expect(draft.confidenceScore).toBeLessThan(belowBreakEvenDraft(campaign(), window)!.confidenceScore!);
    expect(belowBreakEvenDraft(withTrust({ stillMovingShare: 0.1 }), window)!.limitations?.some((l) => l.code === 'COURIER_OUTCOME_NOT_FINAL')).toBe(false);
  });
});

describe('cutShare', () => {
  it.each([[0.02, 0.1], [0.4, 0.4], [0.97, 0.5]])('shortfall %s → cut %s', (shortfall, expected) => {
    expect(cutShare(shortfall)).toBe(expected);
  });
});

describe('headroomDraft', () => {
  const strong = campaign({ current: weekOf(7000, 3, 60), previous: weekOf(7000, 3.1, 58) });
  it('scales within the 20% cap and gives a low-to-high range', () => {
    const draft = headroomDraft(strong, window)!;
    expect(draft.decision.action).toBe('SCALE');
    expect(draft.decision.change).toMatchObject({ from: 1000 });
    expect((draft.decision.change as { to: number }).to).toBeLessThanOrEqual(1200);
    const money = draft.decision.moneyAtStake!;
    expect(money.low!).toBeLessThanOrEqual(money.expected!);
    expect(money.expected!).toBeLessThanOrEqual(money.high!);
  });

  it.each([
    ['too few credited orders', campaign({ current: weekOf(7000, 3, 5), previous: weekOf(7000, 3.1, 58) })],
    ['only 10% above break-even', campaign({ current: weekOf(7000, 2.2, 60), previous: weekOf(7000, 2.2, 60) })],
    ['return is falling', campaign({ current: weekOf(7000, 2.6, 60), previous: weekOf(7000, 3.6, 70) })],
    ['break-even partial', campaign({ breakEven: knownBreakEven({ state: 'PARTIAL' }) })],
    ['never breaks even', campaign({ breakEven: knownBreakEven({ neverBreaksEven: true, roas: null }) })],
  ])('does not fire when %s', (_name, input) => {
    expect(headroomDraft(input, window)).toBeNull();
  });
});

describe('spendWithoutPurchasesDraft', () => {
  const none = campaign({ current: weekOf(7000, 0, 0, { providerConversions: 0 }), previous: weekOf(6000, 0, 0, { providerConversions: 0 }) });
  it('stops a campaign with spend and no credited order in two weeks', () => {
    const draft = spendWithoutPurchasesDraft(none, window)!;
    expect(draft.decision.action).toBe('CUT');
    expect(draft.decision.moneyAtStake?.expected).toBe(7000);
  });
  it('does not fire when the platform reports conversions', () => {
    expect(spendWithoutPurchasesDraft(campaign({ ...none, current: weekOf(7000, 0, 0, { providerConversions: 3 }) }), window)).toBeNull();
  });
  it('does not fire when a week had a credited order', () => {
    expect(spendWithoutPurchasesDraft(campaign({ ...none, previous: weekOf(6000, 1, 2, { providerConversions: 0 }) }), window)).toBeNull();
  });
});

describe('fillInputsDraft', () => {
  const unknown = (code: string) =>
    campaign({ breakEven: knownBreakEven({ state: 'UNKNOWN', roas: null, cpa: null, marginRatio: null, missing: [{ code, message: 'Some product costs are missing.' } as never] }) });
  it('asks for costs, with money Unknown', () => {
    const draft = fillInputsDraft(unknown('PRODUCT_COST_MISSING'), window)!;
    expect(draft.ruleId).toBe('ads_fill_costs_to_unlock');
    expect(draft.decision.action).toBe('FILL_COSTS');
    expect(draft.decision.moneyAtStake?.state).toBe('UNKNOWN');
  });
  it('asks for product links when none are mapped', () => {
    expect(fillInputsDraft(unknown('NO_MAPPED_PRODUCTS'), window)!.ruleId).toBe('ads_link_products_to_unlock');
  });
  it('ignores a campaign with a small share of spend', () => {
    expect(fillInputsDraft({ ...unknown('PRODUCT_COST_MISSING'), spendShare: 0.03 }, window)).toBeNull();
  });
});

describe('adsDecisionDrafts', () => {
  it('returns nothing for a campaign that is simply fine', () => {
    expect(adsDecisionDrafts(campaign({ current: weekOf(7000, 2.1, 40), previous: weekOf(7000, 2.1, 40) }), window)).toEqual([]);
  });
  it('tells a campaign with no orders at all once, as spend without purchases, not also as below break-even', () => {
    const none = campaign({ current: weekOf(7000, 0, 0, { providerConversions: 0 }), previous: weekOf(6000, 0, 0, { providerConversions: 0 }) });
    expect(adsDecisionDrafts(none, window).map((draft) => draft.ruleId)).toEqual(['ads_spend_without_purchases']);
  });
});
