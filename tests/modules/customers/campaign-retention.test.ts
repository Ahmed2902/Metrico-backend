import { describe, expect, it } from 'vitest';

import { buildRetention, ltvAdjusted } from '../../../src/modules/customers/campaign-retention.js';
import type { CustomerOrderFact } from '../../../src/modules/customers/customer-aggregates.js';

const TODAY = '2026-12-09';
const dayOf = (offsetFromToday: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - offsetFromToday * 86_400_000).toISOString().slice(0, 10);

let n = 0;
const order = (over: Partial<CustomerOrderFact>): CustomerOrderFact => ({
  orderId: `o${++n}`, customerKey: null, date: dayOf(100), customerOrderIndex: 1, netRevenue: 100, contribution: 40, channel: null, firstProduct: null, campaign: null, ...over,
});

/** `customers` customers whose first order (100 days ago) was credited to `campaign`, `repeaters` of whom ordered again 20 days later. */
function cohort(campaign: string | null, customers: number, repeaters: number, opts: { firstAge?: number; repeatContribution?: number | null; firstContribution?: number | null } = {}): CustomerOrderFact[] {
  const age = opts.firstAge ?? 100;
  const facts: CustomerOrderFact[] = [];
  for (let i = 0; i < customers; i++) {
    const key = `${campaign ?? 'organic'}-${age}-${i}-${n}`;
    facts.push(order({ customerKey: key, date: dayOf(age), customerOrderIndex: 1, campaign, contribution: opts.firstContribution === undefined ? 40 : opts.firstContribution }));
    if (i < repeaters) facts.push(order({ customerKey: key, date: dayOf(age - 20), customerOrderIndex: 2, campaign: null, contribution: opts.repeatContribution === undefined ? 30 : opts.repeatContribution }));
  }
  return facts;
}

describe('buildRetention', () => {
  it('is NOT_CAPTURED, with nothing to show, when no order carries a customer', () => {
    const read = buildRetention([order({}), order({})], TODAY);
    expect(read.state).toBe('NOT_CAPTURED');
    expect(read.campaigns).toEqual([]);
    expect(ltvAdjusted(read, 'META:c1', { spend: 1000, newCustomers: 10 }).state).toBe('NOT_CAPTURED');
  });

  it('reads repeat rate at 30, 60 and 90 days over customers old enough to have lived through each', () => {
    const facts = [...cohort('META:c1', 50, 25, { firstAge: 100 }), ...cohort('META:c1', 40, 10, { firstAge: 45 })];
    const [c1] = buildRetention(facts, TODAY).campaigns;
    const at = (days: number) => c1!.points.find((p) => p.days === days)!;
    // At 90 days only the 100-day-old customers have matured.
    expect(at(90)).toMatchObject({ customers: 50, repeatRate: 0.5 });
    // At 30 days both groups have: the 45-day-old repeated 25 days after the first order, inside 30 days; the 100-day-old after 20.
    expect(at(30)).toMatchObject({ customers: 90 });
    expect(at(30).repeatRate).toBeCloseTo(35 / 90, 3);
    expect(c1!.customers).toBe(90);
  });

  it('counts customers by the campaign of their first order, not of a later one', () => {
    const facts = [...cohort('META:a', 40, 20), ...cohort('TIKTOK:b', 35, 5)];
    const read = buildRetention(facts, TODAY);
    expect(read.campaigns.map((c) => c.campaign).sort()).toEqual(['META:a', 'TIKTOK:b']);
    expect(read.store.customers).toBe(75);
  });

  it('leaves a customer with an unverified first order out', () => {
    const facts = [order({ customerKey: 'x', customerOrderIndex: 2, date: dayOf(100), campaign: 'META:a' })];
    expect(buildRetention(facts, TODAY).campaigns).toEqual([]);
  });

  it('carries no customer key or order id anywhere in the result', () => {
    const facts = [...cohort('META:a', 40, 20), ...cohort(null, 120, 30)];
    const text = JSON.stringify(buildRetention(facts, TODAY));
    expect(text).not.toContain('META:a-100');
    expect(text).not.toMatch(/"o\d+"/);
    expect(text).not.toContain('customerKey');
    expect(text).not.toContain('orderId');
  });
});

describe('ltvAdjusted', () => {
  const store = cohort(null, 150, 30); // store repeat rate 20% (plus the campaigns below)
  const strong = cohort('META:strong', 60, 36); // 60%
  const weak = cohort('META:weak', 60, 3); // 5%

  it('shows a strong campaign’s repeat rate against the store, with a payback when it pays back', () => {
    const read = buildRetention([...store, ...strong, ...weak], TODAY);
    const line = ltvAdjusted(read, 'META:strong', { spend: 1000, newCustomers: 10 });
    expect(line.state).toBe('READY');
    expect(line.horizonDays).toBe(90);
    expect(line.repeatRate).toBe(0.6);
    expect(line.repeatRateVsStore).toBeGreaterThan(1); // far above the store average
    expect(line.acquisitionCostPerCustomer).toBe(100);
    // First order contribution 40 per customer; repeats add 0.6 × 30 = 18 by day 30: 58 < 100, so payback is beyond the horizon.
    expect(line.paybackState).toBe('BEYOND_HORIZON');
    const cheap = ltvAdjusted(read, 'META:strong', { spend: 500, newCustomers: 10 }); // 50 per customer: 40 + 18 ≥ 50 inside 30 days
    expect(cheap.paybackState).toBe('WITHIN_HORIZON');
    expect(cheap.paybackDays).toBeGreaterThan(0);
    expect(cheap.paybackDays).toBeLessThanOrEqual(30);
  });

  it('shows a weak campaign far under the store average', () => {
    const line = ltvAdjusted(buildRetention([...store, ...strong, ...weak], TODAY), 'META:weak', { spend: null, newCustomers: null });
    expect(line.state).toBe('READY');
    expect(line.repeatRateVsStore).toBeLessThan(-0.5);
    expect(line.acquisitionCostPerCustomer).toBeNull();
    expect(line.paybackState).toBe('UNKNOWN');
  });

  it('says nothing when too few matured customers: the cohort gate', () => {
    const read = buildRetention([...store, ...cohort('META:tiny', 12, 6)], TODAY);
    const line = ltvAdjusted(read, 'META:tiny', { spend: 100, newCustomers: 10 });
    expect(line.state).toBe('TOO_SMALL');
    expect(line.repeatRate).toBeNull();
  });

  it('says nothing for a campaign whose customers are too young to have lived through 30 days', () => {
    const read = buildRetention([...store, ...cohort('META:young', 80, 10, { firstAge: 10 })], TODAY);
    expect(ltvAdjusted(read, 'META:young', { spend: 100, newCustomers: 10 }).state).toBe('TOO_SMALL');
  });

  it('keeps the store comparison empty, not invented, when the store sample is small', () => {
    const read = buildRetention([...cohort('META:solo', 60, 30)], TODAY);
    const line = ltvAdjusted(read, 'META:solo', { spend: null, newCustomers: null });
    expect(line.state).toBe('READY');
    expect(line.storeRepeatRate).toBeNull(); // 60 store customers is under the 100 gate
    expect(line.repeatRateVsStore).toBeNull();
  });

  it('marks contribution PARTIAL when an order has no known cost, and has no payback without a first-order contribution', () => {
    const read = buildRetention([...store, ...cohort('META:nocost', 60, 30, { firstContribution: null, repeatContribution: null })], TODAY);
    const line = ltvAdjusted(read, 'META:nocost', { spend: 1000, newCustomers: 10 });
    expect(line.firstOrderContributionPerCustomer).toBeNull();
    expect(line.paybackState).toBe('UNKNOWN');
    expect(line.contributionState).not.toBe('KNOWN');
  });
});
