import { describe, expect, it } from 'vitest';

import { deliveryFindingDrafts, type DeliveryFindingInput, type DeliveryFindingProvider } from '../../../src/modules/delivery-health/delivery-health.findings.js';
import { providerHealth, type DeliveryRow, type OrderGapRow } from '../../../src/modules/delivery-health/delivery-health.model.js';
import { buildDefaultFindingRegistry } from '../../../src/modules/intelligence/findings/default-registry.js';

const days = ['2026-03-01'];
const zero = (): DeliveryRow['identifiers'] => ({ clickId: 0, browserId: 0, email: 0, phone: 0, externalId: 0, userAgent: 0, ip: 0 });
const row = (over: Partial<DeliveryRow>): DeliveryRow => ({ day: '2026-03-01', provider: 'META', eventName: 'PURCHASE', status: 'DELIVERED', reasonCode: null, count: 0, late: 0, overdue: 0, measured: 0, identifiers: zero(), ...over });

/** A synthetic delivery log: the counts of each outcome for one platform, run through the same model the API uses. */
function side(counts: { accepted?: number; dead?: number; late?: number; reason?: string }, orders: Partial<OrderGapRow>, mode: 'LIVE' | 'SHADOW' = 'LIVE') {
  const rows: DeliveryRow[] = [];
  if (counts.accepted) rows.push(row({ status: 'DELIVERED', count: counts.accepted, late: counts.late ?? 0 }));
  if (counts.dead) rows.push(row({ status: 'DEAD', count: counts.dead, reasonCode: counts.reason ?? 'PROVIDER_REJECTED' }));
  const gap: OrderGapRow = { provider: 'META', orders: 0, accepted: 0, waiting: 0, failed: 0, excluded: 0, notQueued: 0, ...orders };
  const h = providerHealth('META', rows, gap, { provider: 'META', active: 1, mode }, days);
  return { state: h.state, purchases: h.purchases, purchaseGap: h.purchaseGap };
}
function input(current: ReturnType<typeof side>, previous: ReturnType<typeof side> | null): DeliveryFindingInput {
  const provider: DeliveryFindingProvider = { provider: 'META', displayLabel: 'Meta', ...current, previous: previous ? { purchases: previous.purchases, purchaseGap: previous.purchaseGap } : null };
  return { range: { from: '2026-03-08', to: '2026-03-14' }, previousRange: previous ? { from: '2026-03-01', to: '2026-03-07' } : null, providers: [provider] };
}
const ids = (i: DeliveryFindingInput) => deliveryFindingDrafts(i).map((d) => d.ruleId);

describe('a platform receiving no purchases', () => {
  it('fires when live, with enough orders and nothing accepted, and goes critical on a bigger store', () => {
    const small = deliveryFindingDrafts(input(side({}, { orders: 8, notQueued: 8 }), null));
    expect(small).toHaveLength(1);
    expect(small[0]).toMatchObject({ ruleId: 'delivery_platform_no_purchases', severity: 'HIGH', externalEntityId: 'META', entityName: 'Meta', category: 'ATTRIBUTION_HEALTH' });
    expect(small[0]!.summary).toContain('8 orders');
    expect(small[0]!.limitations.map((l) => l.code)).toContain('DELIVERY_NOT_ATTRIBUTION');
    expect(deliveryFindingDrafts(input(side({}, { orders: 25, notQueued: 25 }), null))[0]!.severity).toBe('CRITICAL');
  });

  it('is silent with few orders, with a mostly waiting backlog, or when anything was accepted', () => {
    expect(ids(input(side({}, { orders: 4, notQueued: 4 }), null))).toEqual([]);
    expect(ids(input(side({}, { orders: 10, waiting: 8, notQueued: 2 }), null))).toEqual([]);
    expect(ids(input(side({ accepted: 9 }, { orders: 10, accepted: 9, notQueued: 1 }), null))).toEqual([]);
  });

  it('is silent for a platform that is shadow mode or has no destination', () => {
    expect(ids(input(side({}, { orders: 30, notQueued: 30 }, 'SHADOW'), null))).toEqual([]);
    const none = input(side({}, { orders: 30, notQueued: 30 }), null);
    none.providers[0]!.state = 'NO_DESTINATION';
    expect(deliveryFindingDrafts(none)).toEqual([]);
  });
});

describe('purchase events dropped against the previous period', () => {
  const previous = side({ accepted: 40 }, { orders: 40, accepted: 40 });
  it('fires when events fell hard while orders held up, with both numbers in the evidence', () => {
    const [d] = deliveryFindingDrafts(input(side({ accepted: 12 }, { orders: 38, accepted: 12, notQueued: 26 }), previous));
    expect(d).toMatchObject({ ruleId: 'delivery_purchase_events_dropped', severity: 'HIGH' });
    expect(d!.summary).toContain('12 purchases against 40');
    expect(d!.evidence).toMatchObject({ accepted: 12, previousAccepted: 40, shopifyOrders: 38, previousShopifyOrders: 40 });
    expect(d!.comparisonStart).toEqual(new Date('2026-03-01T00:00:00.000Z'));
  });
  it('is silent when the store itself slowed down, on a small previous count, on a mild drop, or with no comparison', () => {
    expect(ids(input(side({ accepted: 12 }, { orders: 12, accepted: 12 }), previous))).toEqual([]);
    expect(ids(input(side({ accepted: 3 }, { orders: 30, accepted: 3, notQueued: 27 }), side({ accepted: 8 }, { orders: 8, accepted: 8 })))).not.toContain('delivery_purchase_events_dropped');
    expect(ids(input(side({ accepted: 30 }, { orders: 38, accepted: 30, notQueued: 8 }), previous))).not.toContain('delivery_purchase_events_dropped');
    expect(ids(input(side({ accepted: 12 }, { orders: 38, accepted: 12, notQueued: 26 }), null))).not.toContain('delivery_purchase_events_dropped');
  });
});

describe('a rising failure rate', () => {
  it('fires when failures are high and above the previous period, naming the top reason', () => {
    const [d] = deliveryFindingDrafts(input(side({ accepted: 30, dead: 10, reason: 'CONNECTION_REAUTH_REQUIRED' }, { orders: 40, accepted: 30, failed: 10 }), side({ accepted: 40, dead: 1 }, { orders: 41, accepted: 40, failed: 1 })));
    expect(d).toMatchObject({ ruleId: 'delivery_failure_rate_rising', severity: 'MEDIUM' });
    expect(d!.summary).toContain('25%');
    expect(d!.summary).toContain('CONNECTION_REAUTH_REQUIRED');
    expect(d!.evidence).toMatchObject({ failureRate: 0.25, topFailureReason: 'CONNECTION_REAUTH_REQUIRED' });
  });
  it('is silent when the rate is not above the floor, not rising, or on too few events', () => {
    const prev = side({ accepted: 40 }, { orders: 40, accepted: 40 });
    expect(ids(input(side({ accepted: 38, dead: 4 }, { orders: 42, accepted: 38, failed: 4 }), prev))).toEqual([]);
    const high = side({ accepted: 30, dead: 10 }, { orders: 40, accepted: 30, failed: 10 });
    expect(ids(input(high, side({ accepted: 30, dead: 10 }, { orders: 40, accepted: 30, failed: 10 })))).not.toContain('delivery_failure_rate_rising');
    expect(ids(input(side({ accepted: 8, dead: 6 }, { orders: 14, accepted: 8, failed: 6 }), prev))).toEqual([]);
  });
});

describe('a large Shopify gap', () => {
  it('fires on failed plus never-queued orders, but not on orders deliberately excluded', () => {
    const [d] = deliveryFindingDrafts(input(side({ accepted: 20 }, { orders: 50, accepted: 20, failed: 5, notQueued: 15, excluded: 10 }), null));
    expect(d).toMatchObject({ ruleId: 'delivery_shopify_gap_large', severity: 'MEDIUM' });
    expect(d!.evidence).toMatchObject({ unexplainedGapRate: 0.4, gapRate: 0.6, excludedOrders: 10 });
    expect(ids(input(side({ accepted: 20 }, { orders: 50, accepted: 20, excluded: 30 }), null))).toEqual([]);
    expect(deliveryFindingDrafts(input(side({ accepted: 10 }, { orders: 50, accepted: 10, failed: 5, notQueued: 25, excluded: 10 }), null))[0]!.severity).toBe('HIGH');
  });
  it('is silent on a small store', () => {
    expect(ids(input(side({ accepted: 5 }, { orders: 15, accepted: 5, notQueued: 10 }), null))).toEqual([]);
  });
});

describe('late events', () => {
  it('fires when a fifth or more of accepted purchases were late', () => {
    const [d] = deliveryFindingDrafts(input(side({ accepted: 20, late: 8 }, { orders: 20, accepted: 20 }), null));
    expect(d).toMatchObject({ ruleId: 'delivery_events_late', severity: 'LOW' });
    expect(deliveryFindingDrafts(input(side({ accepted: 20, late: 12 }, { orders: 20, accepted: 20 }), null))[0]!.severity).toBe('MEDIUM');
    expect(ids(input(side({ accepted: 20, late: 3 }, { orders: 20, accepted: 20 }), null))).toEqual([]);
    expect(ids(input(side({ accepted: 5, late: 5 }, { orders: 5, accepted: 5 }), null))).toEqual([]);
  });
});

describe('registry', () => {
  it('registers every delivery rule so its findings can be built', () => {
    const registry = buildDefaultFindingRegistry();
    for (const ruleId of ['delivery_platform_no_purchases', 'delivery_purchase_events_dropped', 'delivery_failure_rate_rising', 'delivery_shopify_gap_large', 'delivery_events_late']) {
      expect(registry.describe(ruleId), ruleId).toMatchObject({ area: 'DATA_QUALITY', domain: 'delivery-health' });
    }
  });
});

describe('tracking decisions on two platforms (AHM-255)', () => {
  it('give each platform its own decision target, so one broken platform never hides another', () => {
    const meta = side({}, { orders: 25, notQueued: 25 });
    const tiktok = { ...side({}, { orders: 25, notQueued: 25 }), };
    const both: DeliveryFindingInput = { range: { from: '2026-03-08', to: '2026-03-14' }, previousRange: null, providers: [{ provider: 'META', displayLabel: 'Meta', ...meta, previous: null }, { provider: 'TIKTOK', displayLabel: 'TikTok', ...tiktok, previous: null }] };
    const targets = deliveryFindingDrafts(both).map((d) => d.decision?.target);
    expect(targets).toEqual([{ type: 'AD_ACCOUNT', id: 'META', name: 'Meta' }, { type: 'AD_ACCOUNT', id: 'TIKTOK', name: 'TikTok' }]);
  });
});
