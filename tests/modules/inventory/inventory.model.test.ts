import { describe, expect, it } from 'vitest';

import { aggregateVariantStock, dailyStockSeries, resolveLocationRules, type LocationFacts } from '../../../src/modules/inventory/inventory.model.js';

const loc = (id: string, over: Partial<LocationFacts> = {}): LocationFacts => ({ id, name: `Loc ${id}`, isActive: true, deletedAt: null, fulfillsOnlineOrders: null, countsTowardStock: null, ...over });
const level = (locationId: string, over: Record<string, number> = {}) => ({ locationId, available: 10, onHand: 12, committed: 2, incoming: 5, updatedAt: new Date('2026-03-10T10:00:00Z'), ...over });

describe('location rules (AHM-196)', () => {
  it('follows precedence: inactive never counts, then the merchant, then Shopify', () => {
    const rules = resolveLocationRules([
      loc('inactive', { isActive: false, countsTowardStock: true, fulfillsOnlineOrders: true }),
      loc('deleted', { deletedAt: new Date(), countsTowardStock: true }),
      loc('merchant-no', { countsTowardStock: false, fulfillsOnlineOrders: true }),
      loc('merchant-yes', { countsTowardStock: true, fulfillsOnlineOrders: false }),
      loc('shopify-yes', { fulfillsOnlineOrders: true }),
      loc('shopify-no', { fulfillsOnlineOrders: false }),
    ]);
    expect(Object.fromEntries(rules.map((r) => [r.locationId, [r.counts, r.source]]))).toEqual({
      inactive: [false, 'INACTIVE'], deleted: [false, 'INACTIVE'], 'merchant-no': [false, 'MERCHANT'], 'merchant-yes': [true, 'MERCHANT'], 'shopify-yes': [true, 'SHOPIFY'], 'shopify-no': [false, 'SHOPIFY'],
    });
  });

  it('counts the only active location when nobody has said, and flags several undecided ones instead of guessing', () => {
    const one = resolveLocationRules([loc('a'), loc('closed', { isActive: false })]);
    expect(one[0]).toMatchObject({ counts: true, source: 'ONLY_LOCATION', needsReview: false });
    const many = resolveLocationRules([loc('a'), loc('b')]);
    expect(many.map((r) => [r.counts, r.source, r.needsReview])).toEqual([[false, 'UNDECIDED', true], [false, 'UNDECIDED', true]]);
    expect(many[0]!.reason).toMatch(/not counted until you do/);
  });
});

describe('variant stock aggregation (AHM-196)', () => {
  const rules = resolveLocationRules([loc('web', { fulfillsOnlineOrders: true }), loc('pos', { fulfillsOnlineOrders: false }), loc('web2', { countsTowardStock: true })]);

  it('sums only counted locations and shows the rest as excluded', () => {
    const s = aggregateVariantStock({ tracked: true, rules, levels: [level('web'), level('web2', { available: 4, onHand: 4, committed: 0, incoming: 0 }), level('pos', { available: 7, onHand: 7, committed: 0, incoming: 1 })] });
    expect(s.state).toBe('KNOWN');
    expect(s.counted).toEqual({ onHand: 16, available: 14, committed: 2, incoming: 5 });
    expect(s.excluded).toEqual({ onHand: 7, available: 7, committed: 0, incoming: 1 });
    expect(s.locationsCounted).toBe(2);
    expect(s.reason).toBeNull();
    expect(s.lastUpdatedAt).toBe('2026-03-10T10:00:00.000Z');
  });

  it('leaves untracked inventory Unknown, never 0, even when levels exist', () => {
    const s = aggregateVariantStock({ tracked: false, rules, levels: [level('web')] });
    expect(s).toMatchObject({ state: 'UNTRACKED', counted: null, excluded: null, oversold: false });
    expect(s.reason).toMatch(/does not track/);
  });

  it('is Unknown when its stock is only at locations that are not counted, and says where it is', () => {
    const s = aggregateVariantStock({ tracked: true, rules, levels: [level('pos')] });
    expect(s).toMatchObject({ state: 'NO_COUNTED_LOCATION', counted: null, excluded: { available: 10 } });
    expect(s.reason).toMatch(/only at locations that are not counted/);
    const none = aggregateVariantStock({ tracked: true, rules, levels: [] });
    expect(none).toMatchObject({ state: 'NO_COUNTED_LOCATION', counted: null, excluded: null });
    expect(none.reason).toMatch(/No stock level/);
  });

  it('keeps a true zero as 0, and flags oversold stock without hiding it', () => {
    const zero = aggregateVariantStock({ tracked: true, rules, levels: [level('web', { available: 0, onHand: 0, committed: 0, incoming: 0 })] });
    expect(zero.counted).toEqual({ onHand: 0, available: 0, committed: 0, incoming: 0 });
    expect(zero.oversold).toBe(false);
    const over = aggregateVariantStock({ tracked: true, rules, levels: [level('web', { available: -3 })] });
    expect(over.counted!.available).toBe(-3);
    expect(over.oversold).toBe(true);
  });
});

describe('daily stock series (AHM-196)', () => {
  const rules = resolveLocationRules([loc('web', { fulfillsOnlineOrders: true }), loc('web2', { fulfillsOnlineOrders: true }), loc('pos', { fulfillsOnlineOrders: false })]);
  const dates = ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04'];
  const dayEnds = dates.map((d) => new Date(`${d}T21:59:59.999Z`));
  const snap = (locationId: string, at: string, available: number) => ({ locationId, observedAt: new Date(at), available, onHand: available + 1, committed: 1, incoming: 0 });

  it('carries the last observation forward, and is Unknown before the first', () => {
    const series = dailyStockSeries({ dates, dayEnds, rules, snapshots: [snap('web', '2026-03-02T08:00:00Z', 20), snap('web', '2026-03-04T08:00:00Z', 5)] });
    expect(series.map((d) => [d.date, d.available, d.locationsObserved])).toEqual([['2026-03-01', null, 0], ['2026-03-02', 20, 1], ['2026-03-03', 20, 1], ['2026-03-04', 5, 1]]);
    expect(series[0]).toMatchObject({ onHand: null, committed: null, incoming: null });
  });

  it('sums counted locations, ignores uncounted ones, and counts a location from its first observation', () => {
    const series = dailyStockSeries({ dates, dayEnds, rules, snapshots: [snap('web', '2026-03-01T08:00:00Z', 10), snap('web2', '2026-03-03T08:00:00Z', 4), snap('pos', '2026-03-01T08:00:00Z', 99)] });
    expect(series.map((d) => [d.available, d.locationsObserved])).toEqual([[10, 1], [10, 1], [14, 2], [14, 2]]);
  });
});
