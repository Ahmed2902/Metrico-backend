import { describe, expect, it } from 'vitest';

import { createPriceChangeFindingSource } from '../../../src/modules/business-performance/price-change-findings.source.js';
import { priceChangeFindingDrafts, type PriceChangeFindingItem } from '../../../src/modules/business-performance/price-change-findings.js';
import { buildDefaultFindingRegistry } from '../../../src/modules/intelligence/findings/default-registry.js';

const side = { from: '2026-03-01', to: '2026-03-28', units: 56, inStockDays: 28, unitsPerDay: 2, netRevenue: 5600, profitPerUnit: 50, profitPerDay: 100 };
const item = (over: Partial<PriceChangeFindingItem> = {}): PriceChangeFindingItem => ({
  variantId: 'v1', productTitle: 'Linen shirt', variantTitle: 'Blue / M', currentPrice: 90, changedOn: '2026-03-29', oldPrice: 120, newPrice: 90, changePercent: -25, source: 'SHOPIFY', windowDays: 28,
  before: side, after: { ...side, from: '2026-03-30', to: '2026-04-26', profitPerUnit: 30, profitPerDay: 60 },
  change: { unitsPerDayPercent: 0, profitPerDay: -40, profitTotal: -1120 }, verdict: 'WORSE', alsoChanged: [], message: '', ...over,
});
const drafts = (...items: PriceChangeFindingItem[]) => priceChangeFindingDrafts({ currency: 'EGP', items });

describe('price_change_worse', () => {
  it('names the variant, both prices and the profit lost per day, and never blames the price', () => {
    const [draft] = drafts(item());
    expect(draft).toMatchObject({ ruleId: 'price_change_worse', severity: 'HIGH', entityType: 'VARIANT', entityId: 'v1', entityName: 'Linen shirt · Blue / M' });
    expect(draft!.suggestedAction).toBe('Consider setting Linen shirt · Blue / M back from EGP 90.00 to EGP 120.00. It makes EGP 40.00 less profit a day since the change.');
    expect(draft!.decision).toMatchObject({ action: 'HOLD', target: { type: 'VARIANT', id: 'v1' }, change: { metric: 'Price', from: 90, to: 120, unit: 'CURRENCY', currency: 'EGP' }, moneyAtStake: { low: 280, expected: 280, high: 280, state: 'KNOWN', horizonDays: 7 } });
    expect(`${draft!.title} ${draft!.summary} ${draft!.suggestedAction}`).not.toMatch(/because|caused|due to/i);
    expect(buildDefaultFindingRegistry().describe('price_change_worse')).toMatchObject({ area: 'MONEY' });
  });

  it('halves the low end and says so when other things moved', () => {
    const [draft] = drafts(item({ alsoChanged: [{ key: 'AD_SPEND', text: 'Ad spend on this product fell from EGP 100.00 to EGP 10.00 a day.' }] }));
    expect(draft!.decision!.moneyAtStake).toMatchObject({ low: 140, expected: 280, state: 'PARTIAL' });
    expect(draft!.limitations.map((l) => l.code)).toEqual(['PRICE_IS_NOT_PROVEN_CAUSE', 'OTHER_THINGS_CHANGED']);
  });

  it('is silent for any other verdict, once the price moved on, and for a deleted variant', () => {
    expect(drafts(item({ verdict: 'BETTER' }), item({ verdict: 'NO_CLEAR_CHANGE' }), item({ verdict: 'COST_UNKNOWN', change: { unitsPerDayPercent: null, profitPerDay: null, profitTotal: null } }))).toEqual([]);
    expect(drafts(item({ currentPrice: 95 }))).toEqual([]);
    expect(drafts(item({ currentPrice: null }))).toEqual([]);
    // An older change of a variant whose latest change went well is history.
    expect(drafts(item(), item({ changedOn: '2026-04-20', verdict: 'BETTER' }))).toEqual([]);
  });

  it('keeps the five largest losses', () => {
    const many = Array.from({ length: 7 }, (_, i) => item({ variantId: `v${i}`, change: { unitsPerDayPercent: 0, profitPerDay: -10 - i, profitTotal: -100 } }));
    expect(drafts(...many).map((d) => d.entityId)).toEqual(['v6', 'v5', 'v4', 'v3', 'v2']);
  });

  it('reads the last 60 days and lets a failed read fail the run', async () => {
    const calls: unknown[] = [];
    await createPriceChangeFindingSource({ recent: async (...args) => (calls.push(args), { currency: 'EGP', items: [] }) })('s1', new Date());
    expect(calls).toEqual([['s1', 60, 500]]);
    await expect(createPriceChangeFindingSource({ recent: () => Promise.reject(new Error('down')) })('s1', new Date())).rejects.toThrow('down');
  });
});
