import { describe, expect, it } from 'vitest';

import type { UnitCost } from '../../../src/modules/costs/index.js';
import { addToGroup, emptyGroup, finish, valueVariant, type VariantFacts } from '../../../src/modules/inventory/valuation.model.js';

const known = (unitCost: number): UnitCost => ({ status: 'KNOWN', unitCost, baseCost: unitCost, customCost: 0, customItems: [], currency: 'EGP', source: 'SHOPIFY', versionId: 'c1', reason: null });
const unknown = (reason: UnitCost['reason'] = 'NO_COST'): UnitCost => ({ status: 'UNKNOWN', unitCost: null, baseCost: null, customCost: 0, customItems: [], currency: 'EGP', source: null, versionId: null, reason });
const facts = (over: Partial<VariantFacts> = {}): VariantFacts => ({ variantId: 'v', productId: 'p', stock: { available: 10 }, stockReason: null, cost: known(50), daysOfCover: 20, forecastState: 'FORECAST', ...over });

describe('Variant valuation (AHM-200)', () => {
  it('is available units times the unit cost', () => {
    expect(valueVariant(facts(), 90)).toMatchObject({ units: 10, value: { amount: 500, state: 'KNOWN' }, slowMoving: 'NOT_SLOW' });
    expect(valueVariant(facts({ stock: { available: 3 }, cost: known(12.345678) }), 90).value.amount).toBe(37.04);
  });

  it('never values an unknown cost at 0', () => {
    const v = valueVariant(facts({ cost: unknown('CURRENCY_MISMATCH') }), 90);
    expect(v.value).toEqual({ amount: null, state: 'UNKNOWN', reason: 'The cost is in another currency than the store.' });
    expect(valueVariant(facts({ cost: unknown('CUSTOM_COST_UNKNOWN') }), 90).value.reason).toMatch(/custom cost/);
  });

  it('does not value stock Shopify gives no count for, and an oversold variant holds nothing', () => {
    const none = valueVariant(facts({ stock: null, stockReason: 'Shopify does not track inventory for this variant, so there is no stock count.' }), 90);
    expect(none).toMatchObject({ units: 0, value: { amount: null, state: 'UNKNOWN' }, slowMoving: null });
    expect(none.value.reason).toMatch(/does not track/);
    expect(valueVariant(facts({ stock: { available: -4 }, forecastState: 'OUT_OF_STOCK' }), 90)).toMatchObject({ units: 0, oversold: true, value: { amount: 0, state: 'KNOWN' }, slowMoving: null });
    // A real empty shelf is 0 whatever its cost.
    expect(valueVariant(facts({ stock: { available: 0 }, cost: unknown() }), 90).value).toEqual({ amount: 0, state: 'KNOWN', reason: null });
  });

  it('classifies slow-moving stock: over N days of cover, or no sales, and leaves out what has too little history', () => {
    expect(valueVariant(facts({ daysOfCover: 90 }), 90).slowMoving).toBe('NOT_SLOW');
    expect(valueVariant(facts({ daysOfCover: 90.1 }), 90).slowMoving).toBe('SLOW');
    expect(valueVariant(facts({ daysOfCover: 60 }), 45).slowMoving).toBe('SLOW');
    expect(valueVariant(facts({ daysOfCover: null, forecastState: 'NO_DEMAND' }), 90)).toMatchObject({ slowMoving: 'SLOW', slowReason: 'No sales in the last 28 days.' });
    expect(valueVariant(facts({ daysOfCover: null, forecastState: 'NOT_ENOUGH_HISTORY' }), 90).slowMoving).toBe('UNCLASSIFIED');
  });
});

describe('Group totals and coverage', () => {
  const total = (rows: Array<[VariantFacts, number?]>, days = 90) => {
    const g = emptyGroup();
    for (const [f] of rows) addToGroup(g, f, valueVariant(f, days));
    return finish(g);
  };

  it('is KNOWN when every unit has a cost, with full coverage', () => {
    expect(total([[facts()], [facts({ variantId: 'w', stock: { available: 2 }, cost: known(10) })]])).toMatchObject({ units: 12, unitsKnownCost: 12, value: { amount: 520, state: 'KNOWN' }, coverage: 1 });
  });

  it('is PARTIAL with an unknown cost: the known part, never 0 for the rest, and the share of units covered', () => {
    const g = total([[facts()], [facts({ variantId: 'u', stock: { available: 5 }, cost: unknown() })]]);
    expect(g).toMatchObject({ units: 15, unitsKnownCost: 10, unitsUnknownCost: 5, value: { amount: 500, state: 'PARTIAL' }, coverage: 0.6667 });
  });

  it('is UNKNOWN when no unit has a cost, and has no coverage figure when nothing is in stock', () => {
    expect(total([[facts({ cost: unknown() })]])).toMatchObject({ value: { amount: null, state: 'UNKNOWN' }, coverage: 0 });
    expect(total([])).toMatchObject({ units: 0, value: { amount: 0, state: 'KNOWN' }, coverage: null });
    expect(total([[facts({ stock: null })]])).toMatchObject({ units: 0, variantsStockUnknown: 1, coverage: null });
  });

  it('sums slow-moving value from known costs only, and keeps unclassified stock apart', () => {
    const g = total([
      [facts({ variantId: 'a', daysOfCover: 200 })], // slow, 500
      [facts({ variantId: 'b', daysOfCover: 10 })], // not slow
      [facts({ variantId: 'c', daysOfCover: 300, cost: unknown() })], // slow but cost unknown: not summed
      [facts({ variantId: 'd', daysOfCover: null, forecastState: 'NOT_ENOUGH_HISTORY', stock: { available: 2 }, cost: known(10) })],
      [facts({ variantId: 'e', stock: { available: -1 } })],
    ]);
    expect(g.slowMoving).toEqual({ variants: 2, units: 10, value: 500, unclassifiedUnits: 2, unclassifiedValue: 20 });
    expect(g.oversoldVariants).toBe(1);
  });
});
