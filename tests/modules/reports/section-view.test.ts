import { describe, expect, it } from 'vitest';

import { reportMoney, sectionView, withoutInternalParts } from '../../../src/modules/reports/index.js';
import { reviewComparison, reviewProducts } from '../../../src/modules/reports/review-section.js';

const line = (key: string, label: string, value: number | null, changePct: number | null = null) => ({ key, label, value, previous: null, changePct, goodWhen: 'UP' });

describe('the plain sections of a report in words', () => {
  it('money: every line with its change, and an Unknown profit says which line is missing', () => {
    const view = sectionView('money', {
      currency: 'EGP', comparison: { from: '2026-03-02', to: '2026-03-08', complete: true, note: null }, marginPct: null, notes: [],
      lines: [line('netRevenue', 'Net sales', 5200.4, 3.21), line('cogs', 'Less product cost', null)], netProfit: line('netProfit', 'Net profit', null),
    })!;
    expect(view.rows.map((r) => [r.label, r.value, r.change])).toEqual([['Net sales', 'EGP\u00a05,200', '+3.2%'], ['Less product cost', 'Unknown', 'no comparison'], ['Net profit', 'Unknown', 'no comparison']]);
    expect(view.notes).toEqual(['Net profit needs every line. Still incomplete: product cost. Open Money to see what to fill in.', 'Changes are against 2026-03-02 to 2026-03-08.']);
  });
  it('money without a whole period before: no changes, and why', () => {
    const view = sectionView('money', { currency: 'USD', comparison: { from: 'a', to: 'b', complete: false, note: 'Nothing is compared.' }, marginPct: 12.5, notes: [], lines: [line('netRevenue', 'Net sales', 10)], netProfit: line('netProfit', 'Net profit', 1.25) })!;
    expect(view.rows.every((r) => r.change === null)).toBe(true);
    expect(view.notes).toEqual(['You kept 12.5% of net sales.', 'Nothing is compared.']);
  });
  it('orders: an amount with an unread order is Unknown, not a smaller number', () => {
    const view = sectionView('commerce', { currency: 'USD', orders: { total: 3, otherCurrency: 1 }, revenue: { byState: { DELIVERED: { orders: 1, amount: 50, unknownAmountOrders: 0 }, PENDING_UNVERIFIED: { orders: 1, amount: 0, unknownAmountOrders: 1 }, EXCLUDED: { orders: 0, amount: 0 } } } })!;
    expect(view.rows).toEqual([{ label: 'Orders', value: '3' }, { label: 'Delivered', value: '$50.00 (1 order)' }, { label: 'Still on the way', value: 'Unknown (1 order)' }]);
    expect(view.notes).toContain('1 order in another currency is not in the amounts.');
  });
  it('delivery: rates in percent, a missing one Unknown, regions as a table', () => {
    const view = sectionView('courierOutcomes', {
      deliveryRate: { state: 'AVAILABLE', value: 0.9518 }, returnToOriginRate: { state: 'DATA_NOT_SYNCED', value: null }, averageDeliveryDays: { state: 'AVAILABLE', value: 3.1 },
      outcomes: { orders: 10, final: 9, delivered: 8, returnedToOrigin: 1, cashAtRisk: { byCurrency: [{ amount: 20, currencyCode: 'USD' }], shipmentsWithoutAmount: 2 }, byRegion: [{ label: 'Cairo', orders: 4, deliveryRate: { state: 'AVAILABLE', value: 1 }, returnToOriginRate: { state: 'AVAILABLE', value: 0 } }] },
    })!;
    expect(Object.fromEntries(view.rows.map((r) => [r.label, r.value]))).toMatchObject({ 'Delivered and kept': '95.2% (8 orders)', 'Came back undelivered': 'Unknown (1 order)', 'Average delivery time': '3.1 days', 'Cash on delivery still on the way': 'At least $20.00' });
    expect(view.notes).toEqual(['1 order has no final result yet.']);
    expect(view.tables).toEqual([{ title: 'By region', columns: ['Orders', 'Delivered', 'Came back undelivered'], rows: [{ label: 'Cairo', cells: ['4', '100%', '0%'] }] }]);
  });
  it('a section with another shape, or no words of its own, gives null', () => {
    for (const [name, section] of [['money', { a: 1 }], ['commerce', { revenue: 5 }], ['fulfilment', null], ['courierOutcomes', {}], ['dataQuality', { score: 1 }], ['constructor', {}], ['other', {}]] as const) expect(sectionView(name, section)).toBeNull();
  });
  it('a missing amount is Unknown and 0 is 0', () => {
    expect([reportMoney(null, 'USD'), reportMoney(undefined, 'USD'), reportMoney(0, 'USD')]).toEqual(['Unknown', 'Unknown', '$0.00']);
  });
});

describe('what the store keeps for itself', () => {
  it('leaves the review without its to-do list and decisions, and the stored report as it was', () => {
    const content = { review: { currency: 'USD', actions: [1], decisions: [2] }, commerce: { a: 1 } };
    expect(withoutInternalParts(content)).toEqual({ review: { currency: 'USD' }, commerce: { a: 1 } });
    expect(content.review.actions).toEqual([1]);
    expect(withoutInternalParts(null)).toBeNull();
  });
});

describe('the comparison and the best sellers of a review', () => {
  const before = { from: '2026-02-01', to: '2026-02-28' };
  it('does not compare with a period of a handful of orders', () => {
    expect(reviewComparison(before, '2026-01-01', 'MONTHLY', { current: 200, previous: 8 })).toMatchObject({ complete: false, note: 'Nothing is compared with the month before. It had only 8 orders.' });
    expect(reviewComparison(before, '2026-01-01', 'MONTHLY', { current: 200, previous: 0 }).note).toContain('It had no orders.');
    expect(reviewComparison(before, '2026-01-01', 'MONTHLY', { current: 200, previous: 20 })).toMatchObject({ complete: true, note: null });
    expect(reviewComparison(before, '2026-01-01', 'MONTHLY', null).complete).toBe(true);
    expect(reviewComparison(before, '2026-02-10', 'MONTHLY', { current: 1, previous: 1 }).complete).toBe(false);
  });
  it('counts delivered units next to money that is counted on delivery', () => {
    const rows = [{ product: { title: 'Mug' }, title: 'Mug', current: { soldUnits: 7, netUnits: 5, netProductRevenue: 100 } }];
    expect(reviewProducts(rows, true).top[0]).toMatchObject({ unitsSold: 5, netRevenue: 100 });
    expect(reviewProducts(rows).top[0]).toMatchObject({ unitsSold: 7 });
  });
});
