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
