import { describe, expect, it } from 'vitest';

import { buildBreakdown, productOf, type BreakdownGroup, type CustomerOrderFact } from '../../../src/modules/customers/customer-aggregates.js';
import { customerFindingDrafts } from '../../../src/modules/customers/customer-findings.js';
import { largestLine } from '../../../src/modules/customers/first-product.js';
import { allocation } from '../shopify/order/line-value.cases.js';

const line = (productId: string, originalTotal: string | null, allocations: unknown = []) => ({ productId, originalTotal, discountedTotal: originalTotal, totalDiscount: '0', discountAllocations: allocations });
const pick = (...lines: ReturnType<typeof line>[]) => {
  const best = largestLine(lines, 'EGP');
  return best === 'UNKNOWN' ? best : best?.productId;
};

describe('the first product: the line worth most after all discounts', () => {
  it('compares the lines after order discounts', () => {
    // a: 200 - 120 = 80. b: 100. Before the discount a looked larger.
    expect(pick(line('a', '200.00', [allocation('120.00')]), line('b', '100.00'))).toBe('b');
  });
  it('ignores an unreadable line that could not be the largest', () => {
    expect(pick(line('a', '100.00'), line('b', '90.00', null))).toBe('a');
  });
  it('is unknown when an unreadable line could be the largest', () => {
    expect(pick(line('a', '100.00'), line('b', '150.00', null))).toBe('UNKNOWN');
    expect(pick(line('a', '100.00'), line('b', null))).toBe('UNKNOWN');
  });
  it('is known when every line in question is the same product', () => {
    expect(pick(line('a', '100.00'), line('a', '150.00', null))).toBe('a');
    expect(pick(line('a', null))).toBe('a');
  });
  it('is nothing without lines', () => expect(pick()).toBeUndefined());
});

const fact = (customerKey: string, over: Partial<CustomerOrderFact>): CustomerOrderFact => ({ orderId: customerKey, customerKey, date: '2026-01-10', customerOrderIndex: 1, netRevenue: 10, contribution: 1, channel: null, firstProduct: null, ...over });

it('keeps "not known", "no product" and a product as three groups, so nobody disappears', () => {
  const { groups } = buildBreakdown([fact('A', { firstProduct: { id: 'p', name: 'Tee' } }), fact('B', {}), fact('C', { firstProductUnknown: true })], productOf, { firstCohort: '2026-01', limit: 10 });
  expect(groups.map(({ key, label, reason, customers }) => ({ key, label, reason, customers }))).toEqual(
    expect.arrayContaining([
      { key: 'p', label: 'Tee', reason: null, customers: 1 },
      { key: 'NO_PRODUCT', label: 'No product', reason: null, customers: 1 },
      { key: null, label: 'First product not known', reason: 'UNREADABLE_LINES', customers: 1 },
    ]),
  );
});

describe('findings and the group that is not known', () => {
  const sum = { amount: 0, knownAmount: 0, state: 'KNOWN' as const, coverage: { known: 0, total: 0 } };
  const group = (key: string | null, customers: number, revenuePerCustomer: number, repeatRate: number): BreakdownGroup => ({ key, label: key ?? 'First product not known', reason: key === null ? 'UNREADABLE_LINES' : null, customers, repeatRate, revenuePerCustomer, contributionPerCustomer: null, revenue: sum, contribution: sum });
  const drafts = (firstProduct: BreakdownGroup[]) => customerFindingDrafts({ currency: 'EGP', period: { range: { from: '2026-04-01', to: '2026-06-29' }, repeatRate: null, customers: 0 } as never, previous: null, cohorts: [], breakdowns: { channel: [], firstProduct }, courierMode: 'NO_COURIER' });

  it('never recommends it, however good it looks', () => {
    expect(drafts([group(null, 200, 900, 0.9), group('p', 100, 100, 0.2), group('q', 100, 100, 0.2)])).toEqual([]);
  });

  it('leaves it out of the comparison and says how many customers that is', () => {
    // p against q: 300 / 100 = 3 times, and 60% against 20%. With the unknown group in the rest, it would be 300 against 700.
    const found = drafts([group('p', 100, 300, 0.6), group('q', 100, 100, 0.2), group(null, 300, 900, 0.9)]);
    expect(found.map((d) => [d.ruleId, d.externalEntityId])).toEqual([['customers_product_ltv_better', 'p'], ['customers_first_product_retention', 'p']]);
    for (const draft of found) {
      expect(draft.limitations.find((l) => l.code === 'FIRST_PRODUCT_NOT_KNOWN')?.message).toContain('300 customers');
      expect(draft.summary).not.toContain('not known');
    }
    expect(found[0]!.evidence).toMatchObject({ baselineRevenuePerCustomer: 100, multiple: 3 });
  });

  it('says nothing of it when there is none', () => {
    expect(drafts([group('p', 100, 300, 0.6), group('q', 100, 100, 0.2)]).flatMap((d) => d.limitations.map((l) => l.code))).not.toContain('FIRST_PRODUCT_NOT_KNOWN');
  });
});
