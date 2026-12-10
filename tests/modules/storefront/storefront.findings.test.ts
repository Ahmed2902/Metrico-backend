import type { DecisionDraft } from '../../../src/modules/intelligence/index.js';
import { describe, expect, it } from 'vitest';

import { storefrontFindingDrafts, type StorefrontFindingInput } from '../../../src/modules/storefront/storefront.findings.js';
import { buildFunnel, type FunnelRow } from '../../../src/modules/storefront/storefront.model.js';
import { buildDefaultFindingRegistry } from '../../../src/modules/intelligence/findings/default-registry.js';

const dates = Array.from({ length: 17 }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')}`);
type Day = { checkouts: number; purchases: number; sessions?: number };
/** A synthetic funnel: one row per day for the main source, plus optional extra sources over the whole period. */
function input(perDay: (date: string, i: number) => Day, extra: Array<Partial<FunnelRow>> = []): StorefrontFindingInput {
  const rows: FunnelRow[] = dates.map((day, i) => {
    const d = perDay(day, i);
    return { day, channel: 'DIRECT', provider: null, paid: null, sessions: d.sessions ?? 100, productViewSessions: 60, addToCartSessions: 30, cartViewSessions: 25, checkoutStartedSessions: d.checkouts, checkoutCompletedSessions: d.purchases, purchaseSessions: d.purchases, purchaseOrders: d.purchases };
  });
  for (const e of extra) rows.push({ day: '2026-03-10', channel: 'PAID_SOCIAL', provider: 'META', paid: true, sessions: 0, productViewSessions: 0, addToCartSessions: 0, cartViewSessions: 0, checkoutStartedSessions: 0, checkoutCompletedSessions: 0, purchaseSessions: 0, purchaseOrders: 0, ...e });
  const funnel = buildFunnel(rows, dates);
  return { days: funnel.byDay, sources: funnel.bySource, range: { from: dates[0]!, to: dates[16]! } };
}
const ids = (i: StorefrontFindingInput) => storefrontFindingDrafts(i).map((d) => d.ruleId);

describe('checkout drop-off spike', () => {
  // 14 baseline days of 10 checkouts and 7 purchases (30% drop-off), then 3 days of 10 checkouts and 3 purchases (70%).
  const spiking = (date: string, i: number): Day => (i >= 14 ? { checkouts: 10, purchases: 3 } : { checkouts: 10, purchases: 7 });
  it('fires when the last three days lose clearly more checkouts than the fourteen before', () => {
    const [d] = storefrontFindingDrafts(input(spiking));
    expect(d).toMatchObject({ ruleId: 'storefront_checkout_dropoff_spike', severity: 'HIGH', category: 'STOREFRONT_FUNNEL', attributionPrecision: 'FIRST_PARTY_OBSERVED' });
    expect(d!.summary).toContain('70%');
    expect(d!.summary).toContain('30%');
    expect(d!.evidence).toMatchObject({ checkoutDropOffRate: 0.7, baselineCheckoutDropOffRate: 0.3, checkoutStartSessions: 30, baselineCheckoutStartSessions: 140 });
    expect(d!.observationStart).toEqual(new Date('2026-03-15T00:00:00.000Z'));
    expect(d!.limitations.map((l) => l.code)).toEqual(expect.arrayContaining(['OBSERVED_NOT_CAUSAL', 'ORDER_LINK_LAG']));
  });
  it('is silent for a small rise, a low absolute rate, or too few checkouts', () => {
    expect(ids(input((_, i) => (i >= 14 ? { checkouts: 10, purchases: 6 } : { checkouts: 10, purchases: 7 })))).toEqual([]);
    expect(ids(input((_, i) => (i >= 14 ? { checkouts: 10, purchases: 7 } : { checkouts: 10, purchases: 9 })))).toEqual([]);
    expect(ids(input((_, i) => (i >= 14 ? { checkouts: 3, purchases: 0 } : { checkouts: 10, purchases: 7 })))).toEqual([]);
    expect(ids(input((_, i) => (i >= 14 ? { checkouts: 10, purchases: 3 } : { checkouts: 3, purchases: 2 })))).toEqual([]);
  });
  it('needs the full window of days', () => {
    const full = input(spiking);
    expect(ids({ ...full, days: full.days.slice(-10) })).toEqual([]);
  });
});

describe('a source with sessions and no purchases', () => {
  const healthy = (): Day => ({ checkouts: 10, purchases: 7, sessions: 100 });
  it('fires for a source with many sessions and no purchase while the store converts', () => {
    const drafts = storefrontFindingDrafts(input(healthy, [{ sessions: 320, addToCartSessions: 40, checkoutStartedSessions: 12 }]));
    const d = drafts.find((x) => x.ruleId === 'storefront_source_sessions_no_purchases')!;
    expect(d).toMatchObject({ severity: 'MEDIUM', entityName: 'Meta ads' });
    expect(d.externalEntityId).toBe('PAID_SOCIAL|META|paid');
    expect(d.evidence).toMatchObject({ sessions: 320, addToCartSessions: 40, checkoutStartSessions: 12, purchaseSessions: 0 });
    expect(d.limitations.map((l) => l.code)).toContain('PURCHASES_NEED_LINKED_SESSION');
  });
  it('is only low for a non-paid or smaller source', () => {
    expect(storefrontFindingDrafts(input(healthy, [{ sessions: 120 }]))[0]).toMatchObject({ severity: 'LOW' });
    expect(storefrontFindingDrafts(input(healthy, [{ sessions: 400, channel: 'EMAIL', provider: null, paid: false }]))[0]).toMatchObject({ severity: 'LOW', entityName: 'Email' });
  });
  it('is silent for few sessions, any purchase, an unknown source, or a store with no linked purchases', () => {
    expect(ids(input(healthy, [{ sessions: 60 }]))).toEqual([]);
    expect(ids(input(healthy, [{ sessions: 300, purchaseSessions: 1 }]))).toEqual([]);
    expect(ids(input(healthy, [{ sessions: 300, channel: null, provider: null, paid: null }]))).toEqual([]);
    expect(ids(input(() => ({ checkouts: 0, purchases: 0, sessions: 100 }), [{ sessions: 300 }]))).toEqual([]);
  });
});

describe('registry', () => {
  it('registers both rules', () => {
    const registry = buildDefaultFindingRegistry();
    for (const ruleId of ['storefront_checkout_dropoff_spike', 'storefront_source_sessions_no_purchases']) expect(registry.describe(ruleId), ruleId).toMatchObject({ domain: 'storefront' });
  });
});

describe('decisions and money at stake (AHM-253)', () => {
  const economics = { currency: 'EGP', contributionPerOrder: 100, state: 'KNOWN' as const, days: 30 };
  const decisionOf = (d: { decision?: unknown } | undefined) => (d as unknown as { decision: DecisionDraft }).decision;
  const spiking = (_: string, i: number): Day => (i >= 14 ? { checkouts: 10, purchases: 3 } : { checkouts: 10, purchases: 7 });

  it('prices a checkout spike as the extra orders lost a week × what an order leaves', () => {
    const [d] = storefrontFindingDrafts({ ...input(spiking), economics });
    // 30 checkouts in 3 days = 70 a week × 40 points more drop-off = 28 orders a week × 100
    expect(decisionOf(d).action).toBe('FIX_CHECKOUT');
    expect(decisionOf(d).moneyAtStake?.expected).toBeCloseTo(2800, 0);
    expect(decisionOf(d).moneyAtStake?.low).toBeCloseTo(1400, 0);
    expect(decisionOf(d).moneyAtStake).toMatchObject({ state: 'KNOWN', currency: 'EGP', horizonDays: 7 });
    expect(d!.suggestedAction).toMatch(/^Test a purchase through checkout now/);
  });

  it('is PARTIAL when only part of the orders have a known contribution', () => {
    const [d] = storefrontFindingDrafts({ ...input(spiking), economics: { ...economics, state: 'PARTIAL' } });
    expect(decisionOf(d).moneyAtStake?.state).toBe('PARTIAL');
  });

  it('leaves the checkout amount Unknown, and says why, without order economics', () => {
    const [d] = storefrontFindingDrafts(input(spiking));
    expect(decisionOf(d).moneyAtStake).toMatchObject({ state: 'UNKNOWN', low: null, expected: null });
    expect(decisionOf(d).moneyAtStake?.basis).toMatch(/costs/);
  });

  it('leaves the amount Unknown when an order leaves nothing', () => {
    const [d] = storefrontFindingDrafts({ ...input(spiking), economics: { ...economics, contributionPerOrder: -5 } });
    expect(decisionOf(d).moneyAtStake?.state).toBe('UNKNOWN');
  });

  it('prices a source with no purchases at its sessions × the other sources’ conversion × what an order leaves', () => {
    const drafts = storefrontFindingDrafts({ ...input(() => ({ checkouts: 10, purchases: 7, sessions: 100 }), [{ sessions: 320, addToCartSessions: 40, checkoutStartedSessions: 12 }]), economics });
    const d = drafts.find((x) => x.ruleId === 'storefront_source_sessions_no_purchases')!;
    const weekly = (320 / 17) * 7;
    const conversion = (7 * 17) / (100 * 17);
    expect(decisionOf(d)).toMatchObject({ action: 'FIX_LANDING', target: { type: 'CHANNEL', name: 'Meta ads' } });
    expect(decisionOf(d).moneyAtStake?.expected).toBeCloseTo(weekly * conversion * 100, 0);
    expect(d.suggestedAction).toMatch(/^Open the landing page Meta ads sends people to/);
  });
});
