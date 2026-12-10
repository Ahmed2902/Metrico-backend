import { describe, expect, it } from 'vitest';
import type { CampaignDecisionInput } from '../../../src/modules/ads/index.js';
import type { BreakEven } from '../../../src/modules/business-performance/index.js';
import { buildChains, chainDrafts, FUNNEL_CHAIN_CONFIG, type CampaignFunnelRead, type CampaignFunnelRow } from '../../../src/modules/storefront/funnel-chain.js';
import { resolveDecisionPrecedence } from '../../../src/modules/intelligence/index.js';

const be: BreakEven = { roas: 2, cpa: 20, marginRatio: 0.5, state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 1, missing: [], basis: 'test' };
const week = (clicks: number | null, impressions = 50_000) => ({
  from: '2026-12-02', to: '2026-12-08', spend: 7000, impressions, clicks, providerRoas: 1.2, providerConversions: 40,
  attributed: { state: 'KNOWN' as const, orders: 40, roas: 1.2, orderValueRoas: 1.4, providerRoas: 1.5, roasGap: 0.1, note: '' },
});
const campaign = (id: string, clicks: number | null = 900, over: Partial<CampaignDecisionInput> = {}): CampaignDecisionInput => ({
  id, providerEntityId: `ext-${id}`, name: `Campaign ${id}`, provider: 'META', currency: 'EGP', storeCurrency: 'EGP',
  budget: { amount: 1000, mode: 'DAILY' }, lastEditedAt: null, current: week(clicks), previous: week(clicks), breakEven: be, spendShare: 0.25, ...over,
});
/** A healthy campaign: 100% reach a product, 20% add, half of those start checkout, a third of those finish. */
const row = (id: string, over: Partial<CampaignFunnelRow> = {}): CampaignFunnelRow => ({
  provider: 'META', campaignExternalId: `ext-${id}`, sessions: 300, productViewSessions: 270, addToCartSessions: 60, checkoutStartedSessions: 30, checkoutCompletedSessions: 12, ...over,
});
const read = (rows: CampaignFunnelRow[], over: Partial<CampaignFunnelRead> = {}): CampaignFunnelRead => ({ rows, paidSessions: rows.reduce((s, r) => s + r.sessions, 0), campaignSessions: rows.reduce((s, r) => s + r.sessions, 0), ...over });
const economics = { currency: 'EGP', contributionPerOrder: 100, state: 'KNOWN' as const, days: 30 };
const context = { economics, window: { start: new Date('2026-11-25T00:00:00Z'), end: new Date('2026-12-08T23:59:59Z'), days: 14 }, now: new Date('2026-12-09T09:00:00Z') };

const base = [campaign('a'), campaign('b'), campaign('c')];
const baseRows = [row('a'), row('b'), row('c')];

describe('buildChains', () => {
  it('finds nothing broken when every campaign behaves alike', () => {
    const chains = buildChains({ campaigns: base, funnel: read(baseRows) });
    expect(chains).toHaveLength(3);
    expect(chains.every((c) => c.firstBroken === null)).toBe(true);
    expect(chains[0]!.steps.map((s) => s.stage)).toEqual(['AD', 'LANDING', 'CART', 'CHECKOUT', 'PURCHASE']);
  });

  it('names the checkout when the ad is fine and carts do not turn into checkouts', () => {
    const rows = [row('a', { checkoutStartedSessions: 6, checkoutCompletedSessions: 3 }), row('b'), row('c')];
    const chain = buildChains({ campaigns: base, funnel: read(rows) }).find((c) => c.campaignId === 'a')!;
    expect(chain.firstBroken).toBe('CHECKOUT');
    expect(chain.adHealthy).toBe(true);
  });

  it('names only the first broken stage when later ones are broken too', () => {
    const rows = [row('a', { productViewSessions: 60, addToCartSessions: 6, checkoutStartedSessions: 1, checkoutCompletedSessions: 0 }), row('b'), row('c')];
    const chain = buildChains({ campaigns: base, funnel: read(rows) }).find((c) => c.campaignId === 'a')!;
    expect(chain.firstBroken).toBe('LANDING');
  });

  it('names the ad when its click rate is far under the same platform’s other campaigns', () => {
    const campaigns = [campaign('a', 200), campaign('b'), campaign('c')];
    const chain = buildChains({ campaigns, funnel: read(baseRows) }).find((c) => c.campaignId === 'a')!;
    expect(chain.firstBroken).toBe('AD');
    expect(chain.adHealthy).toBe(false);
  });

  it('is Unknown at the ad stage without clicks, not broken', () => {
    const campaigns = [campaign('a', null), campaign('b'), campaign('c')];
    const chain = buildChains({ campaigns, funnel: read(baseRows) }).find((c) => c.campaignId === 'a')!;
    expect(chain.steps[0]).toMatchObject({ stage: 'AD', status: 'UNKNOWN', rate: null });
    expect(chain.adHealthy).toBe(false);
  });

  it.each([
    ['too few sessions for the campaign', [row('a', { sessions: 150, productViewSessions: 10 }), row('b'), row('c')]],
    ['no other campaign to compare with', [row('a')]],
  ])('makes no chain with %s', (_name, rows) => {
    const campaigns = [campaign('a'), ...(rows.length > 1 ? [campaign('b'), campaign('c')] : [])];
    const chains = buildChains({ campaigns, funnel: read(rows) });
    expect(chains.find((c) => c.campaignId === 'a')).toBeUndefined();
  });

  it('makes no chain when most paid sessions carry no campaign id', () => {
    const rows = [row('a', { productViewSessions: 10 }), row('b'), row('c')];
    expect(buildChains({ campaigns: base, funnel: read(rows, { paidSessions: 3000 }) })).toEqual([]);
  });

  it('leaves a stage Unknown when too few shoppers reached it', () => {
    const rows = [row('a', { addToCartSessions: 10, checkoutStartedSessions: 2, checkoutCompletedSessions: 0 }), row('b'), row('c')];
    const chain = buildChains({ campaigns: base, funnel: read(rows) }).find((c) => c.campaignId === 'a')!;
    expect(chain.steps.find((s) => s.stage === 'CHECKOUT')).toMatchObject({ status: 'UNKNOWN' });
  });
});

describe('chainDrafts', () => {
  const broken = () => {
    const rows = [row('a', { checkoutStartedSessions: 6, checkoutCompletedSessions: 3 }), row('b'), row('c')];
    return buildChains({ campaigns: base, funnel: read(rows) });
  };

  it('turns a broken checkout under a healthy ad into a FIX_CHECKOUT decision that says not to cut', () => {
    const [draft] = chainDrafts(broken(), base, context);
    expect(draft!.ruleId).toBe('funnel_ad_healthy_checkout_broken');
    expect(draft!.entityType).toBe('CAMPAIGN');
    expect(draft!.entityId).toBe('a');
    expect(draft!.decision).toMatchObject({ action: 'FIX_CHECKOUT', target: { type: 'CAMPAIGN', id: 'a' } });
    expect(draft!.decision!.because!.map((b) => b.domain)).toEqual(['FUNNEL', 'ADS']);
    expect(draft!.summary).toContain('Cutting the budget would not fix it.');
    expect(draft!.decision!.moneyAtStake!.state).toBe('KNOWN');
  });

  it('uses the plain rule id and FIX_LANDING for a landing page problem', () => {
    const rows = [row('a', { productViewSessions: 60 }), row('b'), row('c')];
    const [draft] = chainDrafts(buildChains({ campaigns: base, funnel: read(rows) }), base, context);
    expect(draft!.ruleId).toBe('funnel_first_broken_stage');
    expect(draft!.decision!.action).toBe('FIX_LANDING');
  });

  it('raises no decision when the ad is the first broken stage: the creative rules own that', () => {
    const campaigns = [campaign('a', 200), campaign('b'), campaign('c')];
    expect(chainDrafts(buildChains({ campaigns, funnel: read(baseRows) }), campaigns, context)).toEqual([]);
  });

  it('prices lost orders as the extra purchases a week at the other campaigns’ rate times what an order leaves', () => {
    const [draft] = chainDrafts(broken(), base, context);
    const money = draft!.decision!.moneyAtStake!;
    // 300 sessions / 14 days × 7 = 150 a week. End to end now 3/300; with the stage at the others' rate it is 3/300 × (0.5/0.2)... see basis
    expect(money.expected).toBeGreaterThan(0);
    expect(money.low).toBe(Math.round(money.expected! * FUNNEL_CHAIN_CONFIG.lowEndShare));
    expect(money.currency).toBe('EGP');
    expect(money.basis).toContain('left per order');
  });

  it('leaves money Unknown with no known cost per order', () => {
    const [draft] = chainDrafts(broken(), base, { ...context, economics: null });
    expect(draft!.decision!.moneyAtStake!.state).toBe('UNKNOWN');
  });

  it('makes no draft for a healthy campaign', () => {
    expect(chainDrafts(buildChains({ campaigns: base, funnel: read(baseRows) }), base, context)).toEqual([]);
  });

  it('outranks a cut on the same campaign', () => {
    const [draft] = chainDrafts(broken(), base, context);
    const cut = { ...draft!, ruleId: 'ads_below_break_even', decision: { ...draft!.decision!, action: 'CUT' as const } };
    const resolved = resolveDecisionPrecedence([cut, draft!]);
    const winner = resolved.find((d) => d.decision !== null && d.decision !== undefined)!;
    expect(winner.decision!.action).toBe('FIX_CHECKOUT');
  });
});
