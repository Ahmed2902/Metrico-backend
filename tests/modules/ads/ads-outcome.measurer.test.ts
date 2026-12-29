import { describe, expect, it, vi } from 'vitest';

import { createAdsOutcomeMeasurer } from '../../../src/modules/ads/ads-outcome.measurer.js';

type Item = { id: string; spend: number | null; currency?: string; updatedAtProvider?: string };
const item = ({ id, spend, currency = 'EGP', updatedAtProvider }: Item) => ({
  entity: { id, providerEntityId: `p-${id}`, name: id, account: { provider: 'META' }, metadata: updatedAtProvider ? { updatedAtProvider } : {} },
  currency, current: { spend, providerRoas: 3, impressions: 5000 },
});
const be = (roas: number | null, margin: number | null, orders = 10) => ({
  attributed: { state: 'KNOWN', orders, roas, orderValueRoas: roas, providerRoas: 3, roasGap: 0, note: '' },
  breakEven: { roas: margin ? 1 / margin : null, cpa: null, marginRatio: margin, state: 'KNOWN', coveredSpendShare: 1, neverBreaksEven: false, productsUsed: 1, missing: [], basis: '' },
  roasVsBreakEven: null,
});

function measurer(items: ReturnType<typeof item>[], results: Record<string, ReturnType<typeof be>>) {
  const entities = { list: vi.fn(async () => ({ items, pagination: { total: items.length } })) };
  const breakEven = { forEntities: vi.fn(async () => new Map(Object.entries(results))) };
  const stores = { storeSettings: vi.fn(async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' })) };
  return { entities, breakEven, instance: createAdsOutcomeMeasurer({ entities: entities as never, breakEven: breakEven as never, stores: stores as never, lineRule: async () => ({ discountNet: false, withoutTax: false }), inStoreCurrency: async (items) => [...items] }) };
}
const window = { from: '2026-12-11', to: '2026-12-17' };
const target = { type: 'CAMPAIGN', id: 'a', name: 'Summer sale' };

describe('ads outcome measurer', () => {
  it('reads the campaign and the store as a whole over the window it is asked for', async () => {
    const { instance, entities } = measurer([item({ id: 'a', spend: 500 }), item({ id: 'b', spend: 500 })], { a: be(2, 0.4), b: be(3, 0.5) });
    const snapshot = await instance.snapshot({ storeId: 's', action: 'CUT', target, window, doneOn: '2026-12-10', now: new Date() });
    expect(entities.list.mock.calls[0]![2]).toMatchObject({ from: '2026-12-11', to: '2026-12-17' });
    // Campaign a: 500 × (2 × 0.4 − 1) = −100. Campaign b: 500 × (3 × 0.5 − 1) = 250.
    expect(snapshot.values).toMatchObject({ spend: 500, creditedRoas: 2, creditedOrders: 10, contribution: -100, blendedSpend: 1000, blendedRoas: 2.5, blendedContribution: 150, blendedCoveredShare: 1 });
    expect(snapshot.caveats).toEqual([]);
  });

  it('leaves blended figures Unknown when too little spend has a known return and margin', async () => {
    const { instance } = measurer([item({ id: 'a', spend: 100 }), item({ id: 'b', spend: 900 })], { a: be(2, 0.4), b: be(null, null) });
    const { values } = await instance.snapshot({ storeId: 's', action: 'CUT', target, window, doneOn: '2026-12-10', now: new Date() });
    expect(values).toMatchObject({ blendedSpend: 1000, blendedRoas: null, blendedContribution: null, blendedCoveredShare: 0.1 });
  });

  it('leaves the campaign profit Unknown without a margin, not zero', async () => {
    const { instance } = measurer([item({ id: 'a', spend: 500 })], { a: be(2, null) });
    const { values } = await instance.snapshot({ storeId: 's', action: 'SCALE', target, window, doneOn: '2026-12-10', now: new Date() });
    expect(values.contribution).toBeNull();
    expect(values.creditedRoas).toBe(2);
  });

  it('says so when the campaign has no ad data in the window', async () => {
    const { instance } = measurer([item({ id: 'b', spend: 500 })], { b: be(2, 0.4) });
    const snapshot = await instance.snapshot({ storeId: 's', action: 'CUT', target, window, doneOn: '2026-12-10', now: new Date() });
    expect(snapshot.values.spend).toBeNull();
    expect(snapshot.caveats[0]).toContain('no ad data');
  });

  it('flags an edit made well after the decision, but not the change being measured', async () => {
    const later = measurer([item({ id: 'a', spend: 500, updatedAtProvider: '2026-12-14T09:00:00Z' })], { a: be(2, 0.4) });
    expect((await later.instance.snapshot({ storeId: 's', action: 'CUT', target, window, doneOn: '2026-12-10', now: new Date() })).caveats[0]).toContain('edited again on 2026-12-14');
    const same = measurer([item({ id: 'a', spend: 500, updatedAtProvider: '2026-12-11T09:00:00Z' })], { a: be(2, 0.4) });
    expect((await same.instance.snapshot({ storeId: 's', action: 'CUT', target, window, doneOn: '2026-12-10', now: new Date() })).caveats).toEqual([]);
    // The baseline window is before the decision: an edit date is never a caveat there.
    const before = measurer([item({ id: 'a', spend: 500, updatedAtProvider: '2026-12-14T09:00:00Z' })], { a: be(2, 0.4) });
    expect((await before.instance.snapshot({ storeId: 's', action: 'CUT', target, window: { from: '2026-12-03', to: '2026-12-09' }, doneOn: '2026-12-10', now: new Date() })).caveats).toEqual([]);
  });

  it('leaves out campaigns in another currency that cannot be converted from the blended figures', async () => {
    const { instance } = measurer([item({ id: 'a', spend: 500 }), item({ id: 'b', spend: 500, currency: 'USD' })], { a: be(2, 0.4), b: be(null, null) });
    const { values } = await instance.snapshot({ storeId: 's', action: 'CUT', target, window, doneOn: '2026-12-10', now: new Date() });
    expect(values.blendedSpend).toBe(500);
  });
});
