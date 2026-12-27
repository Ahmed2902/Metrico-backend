import { describe, expect, it } from 'vitest';

import { periodMetrics, type CustomerOrderFact } from '../../../src/modules/customers/customer-aggregates.js';
import { scrubMoney } from '../../../src/modules/stores/money-access.js';
import { customerSummary } from '../../../src/modules/customers/customer-summary.js';

const f = (orderId: string, customerKey: string | null, date: string, idx: number | null, net: number | null, contribution: number | null): CustomerOrderFact => ({ orderId, customerKey, date, customerOrderIndex: idx, netRevenue: net, contribution, channel: null, firstProduct: null, campaign: null });
const range = { from: '2026-12-10', to: '2026-12-12' };

describe('customer summary (AHM-261)', () => {
  const facts = [f('1', 'a', '2026-12-10', 1, 100, 40), f('2', 'b', '2026-12-11', 1, 200, 80), f('3', 'a', '2026-12-12', 2, 100, 40), f('4', null, '2026-12-12', null, 50, 10)];
  const current = periodMetrics(facts, range);

  it('divides by customers, leaves guest orders out and gives the cost ratio', () => {
    const s = customerSummary({ facts, current, previous: null, currentMoney: { adSpend: 100, netProfit: 60 }, previousMoney: null });
    expect(s.customers.value).toBe(2);
    expect(s.salesPerCustomer.value).toBe(200);
    expect(s.contributionPerCustomer.value).toBe(80);
    expect(s.profitPerCustomer.value).toBe(30);
    expect(s.costPerNewCustomer.value).toBe(50);
    expect(s.costRatio.value).toBe(1.6);
    expect(s.contributionCoverage.known).toBe(s.contributionCoverage.total);
    expect(s.repeatSplit.current.newCustomers).toBe(2);
  });

  it('is Unknown, never 0, when ad spend or profit is Unknown', () => {
    const s = customerSummary({ facts, current, previous: null, currentMoney: { adSpend: null, netProfit: null }, previousMoney: null });
    expect(s.costPerNewCustomer.value).toBeNull();
    expect(s.profitPerCustomer.value).toBeNull();
    expect(s.costRatio.value).toBeNull();
    expect(s.contributionCoverage.known).toBeLessThanOrEqual(s.contributionCoverage.total);
  });

  it('is Unknown when Money cannot be read at all', () => {
    const s = customerSummary({ facts, current, previous: null, currentMoney: null, previousMoney: null });
    expect(s.costRatio.value).toBeNull();
    expect(s.salesPerCustomer.value).toBe(200);
  });

  it('leaves no money figure for a viewer', () => {
    const s = customerSummary({ facts, current, previous: null, currentMoney: { adSpend: 100, netProfit: 60 }, previousMoney: null });
    const scrubbed = JSON.stringify(scrubMoney(s));
    for (const n of ['200', '80', '30', '1.6']) expect(scrubbed).not.toMatch(new RegExp(`:${n}[,}]`));
    expect(scrubbed).not.toContain('"newSales":100');
  });

  it('has one point for every day: 0 without orders, null when nobody knows whose the orders were', () => {
    const s = customerSummary({ facts, current: periodMetrics(facts, { from: '2026-12-09', to: '2026-12-13' }), previous: periodMetrics(facts, { from: '2026-12-04', to: '2026-12-08' }), currentMoney: null, previousMoney: null });
    expect(s.series.current).toEqual([
      { date: '2026-12-09', newSales: 0, returningSales: 0 },
      { date: '2026-12-10', newSales: 100, returningSales: 0 },
      { date: '2026-12-11', newSales: 200, returningSales: 0 },
      { date: '2026-12-12', newSales: 0, returningSales: 100 },
      { date: '2026-12-13', newSales: 0, returningSales: 0 },
    ]);
    expect(s.series.previous).toHaveLength(5);
    const nobody = [f('9', null, '2026-12-10', null, 50, 10)];
    expect(customerSummary({ facts: nobody, current: periodMetrics(nobody, range), previous: null, currentMoney: null, previousMoney: null }).series.current[0]).toEqual({ date: '2026-12-10', newSales: null, returningSales: null });
  });

  it('carries no customer key', () => {
    const s = customerSummary({ facts, current, previous: null, currentMoney: { adSpend: 1, netProfit: 1 }, previousMoney: null });
    expect(JSON.stringify(s)).not.toMatch(/"customerKey"|"a"|"b"/);
  });
});
