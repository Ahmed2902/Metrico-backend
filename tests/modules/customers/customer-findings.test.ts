import { describe, expect, it, vi } from 'vitest';

import { buildDefaultFindingRegistry } from '../../../src/modules/intelligence/findings/default-registry.js';
import { createCustomerFindingSource } from '../../../src/modules/customers/customer-findings.source.js';
import { customerFindingDrafts, type CustomerFindingInput } from '../../../src/modules/customers/customer-findings.js';
import type { BreakdownGroup, Cohort, CohortMonth, PeriodMetrics } from '../../../src/modules/customers/customer-aggregates.js';

const sum = { amount: 0, knownAmount: 0, state: 'KNOWN' as const, coverage: { known: 0, total: 0 } };
const period = (over: Partial<PeriodMetrics> = {}, from = '2026-04-01', to = '2026-06-29'): PeriodMetrics => ({
  range: { from, to }, orders: 100, guestOrders: 0, newOrders: 60, returningOrders: 40, unknownOrders: 0, customers: 80, newCustomers: 50, returningCustomers: 30, unknownCustomers: 0,
  repeatRate: 0.4, ordersPerCustomer: 1.2, netRevenue: { total: sum, new: sum, returning: sum, unknown: sum }, aov: { new: 100, returning: 120 }, daysToSecondOrder: { average: 30, customers: 10 }, ...over,
});
const month = (k: number, retention: number | null, complete = true): CohortMonth => ({ month: k, reached: retention !== null, complete, retention, revenuePerCustomer: null, contributionPerCustomer: null, revenue: null, contribution: null });
const cohort = (name: string, customers: number, retention: Array<number | null>): Cohort => ({ cohort: name, customers, months: [month(0, 1), ...retention.map((r, i) => month(i + 1, r, r !== null))] });
const group = (key: string, customers: number, revenuePerCustomer: number | null): BreakdownGroup => ({ key, label: key, reason: null, customers, repeatRate: 0.3, revenuePerCustomer, contributionPerCustomer: null, revenue: sum, contribution: sum });

const input = (over: Partial<CustomerFindingInput> = {}): CustomerFindingInput => ({
  currency: 'EGP',
  period: period(),
  previous: period({}, '2026-01-01', '2026-03-31'),
  cohorts: [],
  breakdowns: { channel: [], firstProduct: [] },
  courierMode: 'NO_COURIER',
  ...over,
});
const ids = (i: CustomerFindingInput) => customerFindingDrafts(i).map((d) => d.ruleId);

describe('repeat rate dropping', () => {
  it('fires on a clear drop, with the numbers in the evidence', () => {
    const [d] = customerFindingDrafts(input({ period: period({ repeatRate: 0.3 }) }));
    expect(d).toMatchObject({ ruleId: 'customers_repeat_rate_dropping', severity: 'MEDIUM' });
    expect(d!.summary).toContain('40% to 30%');
    expect(d!.evidence).toMatchObject({ repeatRate: 0.3, previousRepeatRate: 0.4 });
    expect(customerFindingDrafts(input({ period: period({ repeatRate: 0.2 }) }))[0]!.severity).toBe('HIGH');
  });
  it('is silent for a small drop, a rise, a missing rate or too few customers', () => {
    expect(ids(input({ period: period({ repeatRate: 0.37 }) }))).toEqual([]);
    expect(ids(input({ period: period({ repeatRate: 0.5 }) }))).toEqual([]);
    expect(ids(input({ period: period({ repeatRate: null }) }))).toEqual([]);
    expect(ids(input({ previous: null, period: period({ repeatRate: 0.1 }) }))).toEqual([]);
    expect(ids(input({ period: period({ repeatRate: 0.1, customers: 10 }) }))).toEqual([]);
    expect(ids(input({ previous: period({ customers: 10 }), period: period({ repeatRate: 0.1 }) }))).toEqual([]);
  });
});

describe('a channel or product worth much more', () => {
  it('fires for the best group, against the customer-weighted rest, and says it is observed not predicted', () => {
    const drafts = customerFindingDrafts(input({ breakdowns: { channel: [group('meta', 40, 200), group('google', 30, 100), group('UNATTRIBUTED', 30, 100)], firstProduct: [] } }));
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ ruleId: 'customers_channel_ltv_better', externalEntityId: 'meta', entityName: 'meta' });
    expect(drafts[0]!.evidence).toMatchObject({ revenuePerCustomer: 200, baselineRevenuePerCustomer: 100, multiple: 2 });
    expect(drafts[0]!.limitations.map((l) => l.code)).toContain('LTV_OBSERVED_NOT_PREDICTED');
  });
  it('works for products too', () => {
    expect(ids(input({ breakdowns: { channel: [], firstProduct: [group('p1', 20, 300), group('p2', 40, 100)] } }))).toEqual(['customers_product_ltv_better']);
  });
  it('is silent for a small gap, a small group, an unknown value, a lone group or the unattributed bucket', () => {
    expect(ids(input({ breakdowns: { channel: [group('a', 40, 140), group('b', 40, 100)], firstProduct: [] } }))).toEqual([]);
    expect(ids(input({ breakdowns: { channel: [group('a', 5, 900), group('b', 40, 100)], firstProduct: [] } }))).toEqual([]);
    expect(ids(input({ breakdowns: { channel: [group('a', 40, null), group('b', 40, 100)], firstProduct: [] } }))).toEqual([]);
    expect(ids(input({ breakdowns: { channel: [group('a', 40, 900)], firstProduct: [] } }))).toEqual([]);
    expect(ids(input({ breakdowns: { channel: [group('UNATTRIBUTED', 40, 900), group('b', 40, 100)], firstProduct: [] } }))).toEqual([]);
  });
});

describe('a cohort retaining worse than the previous three', () => {
  const four = (latest: number | null) => [
    cohort('2026-01', 50, [0.2, 0.15, 0.1]),
    cohort('2026-02', 50, [0.22, 0.14, 0.1]),
    cohort('2026-03', 50, [0.18, 0.16, 0.1]),
    cohort('2026-04', 50, [latest, null, null]),
  ];
  it('fires at the latest month the newest cohort has fully lived through', () => {
    const [d] = customerFindingDrafts(input({ cohorts: four(0.1) }));
    expect(d).toMatchObject({ ruleId: 'customers_cohort_retaining_worse', externalEntityId: '2026-04' });
    expect(d!.evidence).toMatchObject({ cohort: '2026-04', cohortMonth: 1, retentionRate: 0.1, baselineRetentionRate: 0.2 });
  });
  it('is silent when retention is close, the history is short, a cohort is small or the month is not complete', () => {
    expect(ids(input({ cohorts: four(0.19) }))).toEqual([]);
    expect(ids(input({ cohorts: four(0.1).slice(1) }))).toEqual([]);
    expect(ids(input({ cohorts: four(0.1).map((c, i) => (i === 1 ? { ...c, customers: 5 } : c)) }))).toEqual([]);
    expect(ids(input({ cohorts: four(null) }))).toEqual([]);
  });
});

describe('every draft', () => {
  const all = input({
    period: period({ repeatRate: 0.2 }),
    breakdowns: { channel: [group('meta', 40, 200), group('google', 40, 100)], firstProduct: [group('p1', 20, 300), group('p2', 40, 100)] },
    cohorts: [cohort('2026-01', 50, [0.2]), cohort('2026-02', 50, [0.2]), cohort('2026-03', 50, [0.2]), cohort('2026-04', 50, [0.05])],
    courierMode: 'COURIER_CONNECTED_OUTCOMES_PENDING',
  });
  it('is registered, lands in the Customers area and carries the courier limitation', () => {
    const registry = buildDefaultFindingRegistry();
    const drafts = customerFindingDrafts(all);
    expect(drafts.map((d) => d.ruleId).sort()).toEqual(['customers_channel_ltv_better', 'customers_cohort_retaining_worse', 'customers_product_ltv_better', 'customers_repeat_rate_dropping']);
    for (const d of drafts) {
      const finding = registry.toFinding(d, { storeId: 's', now: new Date('2026-06-30T00:00:00Z'), courierMode: 'none' });
      expect(finding?.area).toBe('CUSTOMERS');
      expect(finding?.impact).toMatchObject({ amount: null, state: 'UNKNOWN' });
      expect(d.limitations.map((l) => l.code)).toContain('COURIER_OUTCOMES_PENDING');
      expect(JSON.stringify(d)).not.toMatch(/customerKey|@|key-/);
    }
  });
  it('has no courier limitation without a courier', () => {
    for (const d of customerFindingDrafts({ ...all, courierMode: 'NO_COURIER' })) expect(d.limitations.map((l) => l.code)).not.toContain('COURIER_OUTCOMES_PENDING');
  });
});

describe('the findings source', () => {
  const read = (state: 'CAPTURED' | 'NOT_CAPTURED') => ({
    currency: 'EGP', identity: { state }, period: period({ repeatRate: 0.2 }), previous: period(), courier: { mode: 'NO_COURIER' },
    cohorts: { items: [] }, breakdowns: { channel: { groups: [] }, firstProduct: { groups: [] } },
  });
  it('reads 90 days against the 90 before, and raises nothing before customer identity is on', async () => {
    const service = { read: vi.fn().mockResolvedValue(read('CAPTURED')) };
    const drafts = await createCustomerFindingSource({ customers: service as never })('store-1');
    expect(service.read).toHaveBeenCalledWith('store-1', expect.objectContaining({ days: 90, compare: true }));
    expect(drafts.map((d) => d.ruleId)).toEqual(['customers_repeat_rate_dropping']);
    service.read.mockResolvedValue(read('NOT_CAPTURED'));
    expect(await createCustomerFindingSource({ customers: service as never })('store-1')).toEqual([]);
  });
  it('lets a failed read fail the run, so the last good findings stay', async () => {
    const service = { read: vi.fn().mockRejectedValue(new Error('db down')) };
    await expect(createCustomerFindingSource({ customers: service as never })('store-1')).rejects.toThrow('db down');
  });
});

describe('customers_first_product_retention (AHM-261)', () => {
  const product = (key: string, customers: number, repeatRate: number | null): BreakdownGroup => ({ ...group(key, customers, 100), repeatRate });

  it('suggests leading ads with a first product whose customers reorder far more, as a SCALE on that product', () => {
    const drafts = customerFindingDrafts(input({ breakdowns: { channel: [], firstProduct: [product('p1', 60, 0.5), product('p2', 100, 0.2), product('p3', 80, 0.22)] } }));
    const d = drafts.find((x) => x.ruleId === 'customers_first_product_retention')!;
    expect(d.decision).toMatchObject({ action: 'SCALE', target: { type: 'PRODUCT', id: 'p1', name: 'p1' } });
    expect(d.decision!.moneyAtStake!.state).toBe('UNKNOWN');
    expect(d.summary).toContain('50%');
  });

  it('is silent for a small group, a small baseline, a small gap or an unknown rate', () => {
    const rule = (groups: BreakdownGroup[]) => ids(input({ breakdowns: { channel: [], firstProduct: groups } })).includes('customers_first_product_retention');
    expect(rule([product('p1', 20, 0.6), product('p2', 200, 0.2)])).toBe(false);
    expect(rule([product('p1', 60, 0.6), product('p2', 60, 0.2)])).toBe(false);
    expect(rule([product('p1', 60, 0.25), product('p2', 200, 0.2)])).toBe(false);
    expect(rule([product('p1', 60, null), product('p2', 200, 0.2)])).toBe(false);
    expect(rule([product('NO_PRODUCT', 60, 0.6), product('p2', 200, 0.2)])).toBe(false);
  });
});
