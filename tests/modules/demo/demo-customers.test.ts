import { describe, expect, it } from 'vitest';

import { assignDemoCustomers } from '../../../src/modules/demo/demo.fixture.js';

describe('demo customers', () => {
  const orders = Array.from({ length: 300 }, (_, i) => ({ processedAt: new Date(Date.UTC(2026, 9, 1) + i * 3_600_000 * 5), customerKey: null as string | null, customerOrderIndex: null as number | null }));

  it('counts each customer’s orders in the order they were placed, starting at 1', () => {
    assignDemoCustomers(orders);
    const byKey = new Map<string, number[]>();
    for (const o of [...orders].sort((a, b) => a.processedAt.getTime() - b.processedAt.getTime())) byKey.set(o.customerKey!, [...(byKey.get(o.customerKey!) ?? []), o.customerOrderIndex!]);
    for (const indexes of byKey.values()) expect(indexes).toEqual(indexes.map((_, i) => i + 1));
  });

  it('gives a believable share of returning customers, with keys that are not personal data', () => {
    assignDemoCustomers(orders);
    const returning = orders.filter((o) => (o.customerOrderIndex ?? 1) > 1).length / orders.length;
    expect(returning).toBeGreaterThan(0.2);
    expect(returning).toBeLessThan(0.8);
    expect(orders.every((o) => /^demo-customer-\d{3}$/.test(o.customerKey!))).toBe(true);
  });
});
