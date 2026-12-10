import { describe, expect, it } from 'vitest';

import { IDENTIFIER_KINDS, providerHealth, type DeliveryRow, type DestinationRow, type OrderGapRow } from '../../../src/modules/delivery-health/delivery-health.model.js';

const ids = (over: Partial<Record<(typeof IDENTIFIER_KINDS)[number], number>> = {}) => Object.fromEntries(IDENTIFIER_KINDS.map((k) => [k, over[k] ?? 0])) as DeliveryRow['identifiers'];
const row = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({ day: '2026-03-02', provider: 'META', eventName: 'PURCHASE', status: 'DELIVERED', reasonCode: null, count: 1, late: 0, overdue: 0, measured: 0, identifiers: ids(), ...over });
const live: DestinationRow = { provider: 'META', active: 1, mode: 'LIVE' };
const days = ['2026-03-01', '2026-03-02', '2026-03-03'];
const gap = (over: Partial<OrderGapRow> = {}): OrderGapRow => ({ provider: 'META', orders: 0, accepted: 0, waiting: 0, failed: 0, excluded: 0, notQueued: 0, ...over });

describe('purchase delivery cell', () => {
  it('counts accepted, failed with reasons, waiting and skipped, and derives the rates', () => {
    const rows = [
      row({ count: 18, late: 3 }),
      row({ status: 'DEAD', reasonCode: 'CONNECTION_REAUTH_REQUIRED', count: 2 }),
      row({ status: 'DEAD', reasonCode: null, count: 1 }),
      row({ status: 'RETRY', count: 4, overdue: 1 }),
      row({ status: 'PENDING', count: 2 }),
      row({ status: 'SKIPPED', reasonCode: 'CONSENT_BLOCKED', count: 5 }),
      row({ provider: 'TIKTOK', count: 99 }),
    ];
    const h = providerHealth('META', rows, gap(), live, days);
    expect(h.purchases).toMatchObject({ accepted: 18, failed: 3, finished: 21, inFlight: 6, overdue: 1, skipped: 5, late: 3 });
    expect(h.purchases.failedByReason).toEqual({ CONNECTION_REAUTH_REQUIRED: 2, UNSPECIFIED: 1 });
    expect(h.purchases.skippedByReason).toEqual({ CONSENT_BLOCKED: 5 });
    expect(h.purchases.acceptanceRate).toBeCloseTo(18 / 21, 4);
    expect(h.purchases.failureRate).toBeCloseTo(3 / 21, 4);
    expect(h.alerts).toEqual(expect.arrayContaining(['PURCHASES_OVERDUE', 'CREDENTIAL_RECONNECT_REQUIRED']));
  });

  it('leaves rates null with nothing finished, never 0', () => {
    const h = providerHealth('META', [row({ status: 'PENDING', count: 3 })], gap(), live, days);
    expect(h.purchases).toMatchObject({ finished: 0, acceptanceRate: null, failureRate: null });
  });

  it('says duplicates are Unknown, not zero', () => {
    const h = providerHealth('META', [row()], gap(), live, days);
    expect(h.purchases.deduplicated).toMatchObject({ state: 'UNKNOWN', count: null });
    expect(h.capabilities).toMatchObject({ platformMatchQuality: false, platformDeduplicationCount: false });
  });
});

describe('Shopify order gap', () => {
  it('reports each order outcome and the rates from the order counts', () => {
    const h = providerHealth('META', [], gap({ orders: 40, accepted: 20, waiting: 4, failed: 6, excluded: 4, notQueued: 6 }), live, days);
    expect(h.purchaseGap).toMatchObject({ state: 'KNOWN', shopifyOrders: 40, accepted: 20, waiting: 4, failed: 6, excluded: 4, notQueued: 6, gapRate: 0.5, unexplainedGapRate: 0.3 });
  });

  it('is Unknown with no orders and for a provider with no gap row', () => {
    expect(providerHealth('META', [], undefined, live, days).purchaseGap).toMatchObject({ state: 'UNKNOWN', shopifyOrders: 0, gapRate: null, unexplainedGapRate: null });
  });

  it('alerts when live, orders exist and nothing was accepted', () => {
    expect(providerHealth('META', [], gap({ orders: 8, notQueued: 8 }), live, days).alerts).toContain('NO_PURCHASES_RECEIVED');
    expect(providerHealth('META', [], gap({ orders: 4, notQueued: 4 }), live, days).alerts).not.toContain('NO_PURCHASES_RECEIVED');
  });
});

describe('provider state', () => {
  it('is NO_DESTINATION, SHADOW, PAUSED or LIVE, and only LIVE raises alerts', () => {
    const bad = gap({ orders: 30, notQueued: 30 });
    expect(providerHealth('META', [], bad, undefined, days).state).toBe('NO_DESTINATION');
    expect(providerHealth('META', [], bad, { provider: 'META', active: 0, mode: null }, days).state).toBe('NO_DESTINATION');
    for (const mode of ['SHADOW', 'PAUSED'] as const) {
      const h = providerHealth('META', [], bad, { provider: 'META', active: 1, mode }, days);
      expect(h.state).toBe(mode);
      expect(h.alerts).toEqual([]);
    }
    expect(providerHealth('META', [], bad, live, days).state).toBe('LIVE');
  });
});

describe('series and events', () => {
  it('has a point for every day of the range, with silent days as zeros, for events that have records', () => {
    const h = providerHealth('META', [row({ day: '2026-03-02', count: 5 })], gap(), live, days);
    const purchase = h.series.filter((s) => s.eventName === 'PURCHASE');
    expect(purchase.map((s) => [s.date, s.accepted])).toEqual([['2026-03-01', 0], ['2026-03-02', 5], ['2026-03-03', 0]]);
    // An event with no records at all has no series, but is listed in events.
    expect(h.series.some((s) => s.eventName === 'ADD_TO_CART')).toBe(false);
    expect(h.events.map((e) => e.eventName)).toEqual(expect.arrayContaining(['PURCHASE', 'PAGE_VIEW', 'PRODUCT_VIEW', 'ADD_TO_CART', 'BEGIN_CHECKOUT']));
  });

  it('marks funnel events a platform does not take as unsupported', () => {
    const tiktok = providerHealth('TIKTOK', [], gap({ provider: 'TIKTOK' }), { provider: 'TIKTOK', active: 1, mode: 'LIVE' }, days);
    expect(tiktok.events.find((e) => e.eventName === 'PAGE_VIEW')).toBeUndefined();
    expect(tiktok.events.find((e) => e.eventName === 'ADD_TO_CART')!.supported).toBe(true);
    const google = providerHealth('GOOGLE_ADS', [], gap({ provider: 'GOOGLE_ADS' }), { provider: 'GOOGLE_ADS', active: 1, mode: 'LIVE' }, days);
    expect(google.events.map((e) => e.eventName)).toEqual(['PURCHASE']);
    // An event that has records but is not a supported kind still shows, flagged.
    const odd = providerHealth('GOOGLE_ADS', [row({ provider: 'GOOGLE_ADS', eventName: 'ADD_TO_CART' })], gap(), live, days);
    expect(odd.events.find((e) => e.eventName === 'ADD_TO_CART')!.supported).toBe(false);
  });
});

describe('identifier coverage', () => {
  it('is the share of delivered events that carried each kind, with no values', () => {
    const rows = [row({ count: 10, measured: 10, identifiers: ids({ clickId: 5, email: 10, ip: 2 }) }), row({ status: 'DEAD', count: 4, measured: 4, identifiers: ids({ clickId: 4 }) })];
    const h = providerHealth('META', rows, gap(), live, days);
    expect(h.match).toMatchObject({ state: 'KNOWN', measured: 10 });
    expect(h.match.coverage).toMatchObject({ clickId: 0.5, email: 1, ip: 0.2, phone: 0 });
    expect(JSON.stringify(h.match)).not.toMatch(/[0-9a-f]{32}/);
  });

  it('is Unknown with nothing measured', () => {
    const h = providerHealth('META', [row({ count: 3 })], gap(), live, days);
    expect(h.match.state).toBe('UNKNOWN');
    expect(Object.values(h.match.coverage).every((v) => v === null)).toBe(true);
  });
});

describe('daily purchase series', () => {
  it('has a point for every day from Shopify orders, even when no delivery record exists', () => {
    const daily = [
      { day: '2026-03-02', provider: 'META' as const, orders: 6, accepted: 4, waiting: 1, failed: 1 },
      { day: '2026-03-02', provider: 'TIKTOK' as const, orders: 6, accepted: 6, waiting: 0, failed: 0 },
    ];
    const h = providerHealth('META', [], gap({ orders: 6 }), live, days, daily);
    expect(h.series).toEqual([]);
    expect(h.purchaseSeries).toEqual([
      { date: '2026-03-01', shopifyOrders: 0, accepted: 0, waiting: 0, failed: 0 },
      { date: '2026-03-02', shopifyOrders: 6, accepted: 4, waiting: 1, failed: 1 },
      { date: '2026-03-03', shopifyOrders: 0, accepted: 0, waiting: 0, failed: 0 },
    ]);
  });
});
