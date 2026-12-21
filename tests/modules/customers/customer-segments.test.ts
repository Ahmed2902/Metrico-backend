import { describe, expect, it } from 'vitest';

import type { CustomerOrderFact } from '../../../src/modules/customers/customer-aggregates.js';
import { buildSegments } from '../../../src/modules/customers/customer-segments.js';

let n = 0;
const order = (customerKey: string | null, date: string, index: number | null, netRevenue: number | null = 10): CustomerOrderFact => ({ orderId: `o${n++}`, customerKey, date, customerOrderIndex: index, netRevenue, contribution: null, channel: null, firstProduct: null });

describe('customer segments', () => {
  const facts = [
    order('a', '2026-12-01', 1),
    order('b', '2026-06-01', 1), order('b', '2026-06-20', 2),
    order('c', '2026-09-01', 1), order('c', '2026-10-01', 2), order('c', '2026-11-01', 3), order('c', '2026-12-10', 4, null),
    order('d', '2026-10-15', 3),
    order(null, '2026-12-01', null),
  ];
  const result = buildSegments(facts, '2026-12-21');

  it('splits customers by how often they buy and leaves guests out', () => {
    expect(result.customers).toBe(4);
    const by = Object.fromEntries(result.segments.map((s) => [s.key, s]));
    expect(by.ONE_TIME!.customers).toBe(1);
    expect(by.REPEAT!.customers).toBe(2);
    expect(by.LOYAL!.customers).toBe(1);
    expect(by.ONE_TIME!.sharePct).toBe(25);
  });

  it('uses Shopify’s own order count, so a customer seen once in the window can still be a repeat customer', () => {
    expect(result.segments.find((s) => s.key === 'REPEAT')!.customers).toBe(2); // b (2 orders) and d (Shopify says their 3rd)
  });

  it('counts at-risk and lapsed repeat customers, never one-time buyers', () => {
    expect(result.winBack.lapsed).toBe(1); // b: last order in June
    expect(result.winBack.atRisk).toBe(1); // d: 67 days ago
  });

  it('counts an order with unknown revenue separately instead of as 0', () => {
    const loyal = result.segments.find((s) => s.key === 'LOYAL')!;
    expect(loyal.ordersWithUnknownRevenue).toBe(1);
    expect(loyal.revenue).toBe(30);
  });

  it('has nothing to say without customers', () => {
    expect(buildSegments([order(null, '2026-12-01', null)], '2026-12-21')).toMatchObject({ customers: 0, winBack: { atRisk: 0, lapsed: 0 } });
  });
});
