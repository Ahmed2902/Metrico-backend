import { describe, expect, it, vi } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { buildBuyingPlan, dueSoon, type PlanVariant } from '../../../src/modules/inventory/buying-plan.model.js';
import { BuyingPlanService } from '../../../src/modules/inventory/buying-plan.service.js';
import { forecastFor, type UnitsOnOrder } from '../../../src/modules/inventory/forecast.model.js';

const today = '2026-03-10';
const variant = (id: string, over: { available?: number; unitsPerDay?: number; supplier?: string | null; onOrder?: Partial<UnitsOnOrder>; tracked?: boolean } = {}): PlanVariant => {
  const { available = 20, unitsPerDay = 2, supplier = 'Nile Textiles', onOrder, tracked = true } = over;
  return {
    variantId: id,
    product: { id: `p-${id}`, title: `Product ${id}` },
    variant: { title: 'Default Title', sku: `SKU-${id}` },
    supplier,
    forecast: forecastFor({
      today,
      tracked,
      stock: { state: tracked ? 'KNOWN' : 'UNTRACKED', reason: tracked ? null : 'Shopify does not track it.', counted: tracked ? { onHand: available, available, committed: 0, incoming: 0 } : null } as never,
      velocity: { days: 28, unitsPerDay, unitsCounted: unitsPerDay * 28, daysCounted: 28, daysOutOfStock: 0, daysUnknown: 0, state: 'KNOWN', reason: null } as never,
      weeklyRates: [2, 2, 2, 2],
      planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true },
      ...(onOrder ? { onOrder: { ordered: 0, planned: 0, expectedArrivalDate: null, ...onOrder } } : {}),
      addDays: addDateDays,
    }),
  };
};
const plan = (variants: PlanVariant[], over: Partial<Parameters<typeof buildBuyingPlan>[0]> = {}) =>
  buildBuyingPlan({ currency: 'EGP', today, coverDays: 30, variants, unitCosts: new Map(), terms: new Map(), purchases: [], payments: [], truncated: null, ...over });

describe('the buying plan', () => {
  it('groups by supplier with the terms, the earliest date and the cost', () => {
    const terms = { supplierName: 'Nile Textiles', depositPercent: 30, balanceDue: 'ON_ARRIVAL' as const, balanceDays: null };
    const result = plan([variant('a'), variant('b', { available: 60, supplier: 'NILE textiles' }), variant('c', { supplier: null })], { unitCosts: new Map([['a', 10], ['b', 5], ['c', 1]]), terms: new Map([['nile textiles', terms]]) });
    expect(result.suppliers.map((s) => [s.supplierName, s.orderBy, s.suggestedCost, s.items.map((i) => i.variantId)])).toEqual([
      ['Nile Textiles', today, 82 * 10 + 42 * 5, ['a', 'b']],
      [null, today, 82, ['c']],
    ]);
    expect(result.suppliers[0]!.terms).toEqual(terms);
    expect(result.suppliers[0]!.items[0]).toMatchObject({ productId: 'p-a', variantTitle: null, available: 20, incoming: 0, onOrder: 0, status: 'REORDER_NOW', orderBy: today, arrivesBy: '2026-03-24', suggestedUnits: 82, unitCost: 10, lineCost: 820 });
    expect(result.totals).toMatchObject({ suggestedCost: 1112, knownCost: 1112, unitsWithoutCost: 0 });
  });

  it('has no total while a cost is missing, only the known part and the units without one', () => {
    const result = plan([variant('a'), variant('b')], { unitCosts: new Map([['a', 10], ['b', null]]) });
    expect(result.totals).toMatchObject({ suggestedCost: null, knownCost: 820, unitsWithoutCost: 82 });
    expect(result.suppliers[0]!.items.find((i) => i.variantId === 'b')).toMatchObject({ unitCost: null, lineCost: null });
  });

  it('keeps a planned-only variant on the list as reorder now, with nothing more to order', () => {
    const [item] = plan([variant('a', { onOrder: { planned: 100 } })]).suppliers[0]!.items;
    expect(item).toMatchObject({ status: 'REORDER_NOW', suggestedUnits: 0, onOrder: 100 });
    expect(item!.reason).toMatch(/planned but not ordered\. Place the order by 2026-03-10/);
  });

  it('drops a variant whose ordered units cover the period', () => {
    expect(plan([variant('a', { onOrder: { ordered: 100 } })]).suppliers).toEqual([]);
  });

  it('says why a variant is not planned instead of leaving it out', () => {
    const result = plan([variant('a', { tracked: false }), variant('b', { unitsPerDay: 0 }), variant('c', { available: 500 })]);
    expect(result.notPlanned.map((n) => n.variantId)).toEqual(['a', 'b']);
    expect(result.notPlanned.every((n) => n.reason.length > 0)).toBe(true);
    expect(result.suppliers).toEqual([]);
  });

  it('coverDays changes the amount', () => {
    expect(plan([variant('a')], { coverDays: 7 }).suppliers[0]!.items[0]!.suggestedUnits).toBe(36);
  });
});

describe('what is due in 30 days', () => {
  const pay = (dueDate: string | null, amount: number | null, over = {}) => ({ status: 'ORDERED' as const, dueDate, amount, currency: 'EGP', ...over });

  it('adds what is due up to 30 days ahead and what is late', () => {
    expect(dueSoon([pay('2026-02-01', 10), pay('2026-04-09', 20), pay('2026-04-10', 40)], today, 'EGP')).toEqual({ amount: 30, reason: null });
    expect(dueSoon([], today, 'EGP')).toEqual({ amount: 0, reason: null });
  });

  it('is unknown with the reason when a date or a rate is missing', () => {
    expect(dueSoon([pay('2026-03-11', 10), pay(null, 5)], today, 'EGP')).toMatchObject({ amount: null, reason: expect.stringMatching(/no due date/) });
    expect(dueSoon([pay('2026-03-11', null, { currency: 'USD' })], today, 'EGP')).toMatchObject({ amount: null, reason: expect.stringMatching(/USD could not be converted to EGP/) });
  });

  it('leaves cancelled purchases out', () => {
    expect(dueSoon([pay(null, 5, { status: 'CANCELLED' }), pay('2026-03-11', 7, { status: 'CANCELLED' })], today, 'EGP').amount).toBe(0);
  });
});

describe('the buying plan service', () => {
  it('uses the purchase price without the merchant’s own extras, skips paid payments and reports a cut list', async () => {
    const item = { ...variant('a'), product: { id: 'p-a', title: 'Product a' } };
    const compute = vi.fn().mockResolvedValue({ facts: { context: { today, store: { currencyCode: 'EGP' } }, total: 1500 }, items: [item], truncated: true });
    const purchase = { status: 'ORDERED', currencyCode: 'USD', payments: [{ paidDate: '2026-03-01', dueDate: '2026-03-01', amount: 9 }, { paidDate: null, dueDate: '2026-03-20', amount: 2 }] };
    const convert = vi.fn(async (amount: number) => amount * 50);
    const service = new BuyingPlanService(
      { compute } as never,
      { outstanding: async () => [purchase], supplierTerms: async () => new Map() } as never,
      { unitCostsAt: async () => new Map([['a', { unitCost: 12, baseCost: 10 }]]) } as never,
      convert,
    );
    const result = await service.read('s1');
    expect(result.suppliers[0]!.items[0]!.unitCost).toBe(10);
    expect(result.totals).toMatchObject({ openPurchases: 1, dueNext30Days: 100, dueNext30DaysReason: null });
    expect(convert).toHaveBeenCalledTimes(1);
    expect(convert).toHaveBeenCalledWith(2, 'USD', 'EGP', today); // no rate exists for a day still ahead
    expect(result.truncated).toEqual({ shown: 1, total: 1500 });
  });
});
