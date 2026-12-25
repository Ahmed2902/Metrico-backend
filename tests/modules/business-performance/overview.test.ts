import { describe, expect, it } from 'vitest';

import { healthDelta, healthGroups, healthLabel, strongestAndRisk, type HealthPart } from '../../../src/modules/business-performance/health-score.js';
import type { Line, Statement, ValueState } from '../../../src/modules/business-performance/money-statement.js';
import { cumulative, marginWarning, platformClaim, profitBreakdown, roasSeries, rtoLine, salesWithVat } from '../../../src/modules/business-performance/overview.js';

const line = (amount: number | null, state: ValueState = amount === null ? 'UNKNOWN' : 'KNOWN'): Line => ({ amount, knownAmount: amount ?? 0, state, coverage: null, sources: [], notes: [] });
const statement = (o: { net?: number | null; profit?: number | null; spend?: number | null } = {}): Statement =>
  ({
    orders: 10,
    revenue: { grossSales: line(1100), discounts: line(0), refunds: line(100), netRevenue: line(o.net === undefined ? 1000 : o.net), shippingCharged: line(50) },
    costs: { cogs: line(400), shippingCost: line(100), paymentFees: line(30), returnLoss: line(20), otherCosts: line(0) },
    adSpend: line(o.spend === undefined ? 200 : o.spend),
    fixedCosts: line(100),
    oneOffExpenses: line(0),
    netProfit: line(o.profit === undefined ? 200 : o.profit),
  }) as unknown as Statement;
const rto = { connected: true, returnedParcels: 2, amount: 300, knownAmount: 300, withoutAmount: 0 };

const part = (key: HealthPart['key'], score: number | null, weight: number): HealthPart => ({ key, label: key, weight, score, value: score, valueLabel: `${score}`, leftOut: score === null ? 'x' : null, fixAt: 'MONEY', detail: '' });

describe('profit breakdown', () => {
  it('adds up to net profit and keeps returns and RTO as information only', () => {
    const lines = profitBreakdown(statement(), rto);
    const sum = lines.filter((l) => l.kind === 'add').reduce((s, l) => s + (l.amount ?? 0), 0) - lines.filter((l) => l.kind === 'subtract').reduce((s, l) => s + (l.amount ?? 0), 0);
    expect(sum).toBe(lines.find((l) => l.key === 'netProfit')!.amount);
    expect(lines.filter((l) => l.kind === 'memo').map((l) => l.key)).toEqual(['refunds', 'rtoNotCollected']);
  });
  it('shows RTO as not available without a courier and Unknown when a returned parcel has no amount, never 0', () => {
    expect(rtoLine({ connected: false, returnedParcels: 0, amount: null, knownAmount: 0, withoutAmount: 0 })).toMatchObject({ state: 'NOT_AVAILABLE', amount: null });
    expect(rtoLine({ connected: true, returnedParcels: 3, amount: null, knownAmount: 200, withoutAmount: 1 })).toMatchObject({ state: 'PARTIAL', amount: null, knownAmount: 200 });
  });
});

describe('margin warning', () => {
  it('warns below the target with real numbers, and says when the target is the default', () => {
    expect(marginWarning(statement({ net: 1000, profit: 120 }), null)).toMatchObject({ actual: 12, threshold: 20, thresholdSource: 'DEFAULT' });
    expect(marginWarning(statement({ net: 1000, profit: 120 }), 10)).toBeNull();
  });
  it('gives no warning when profit or revenue is Unknown', () => {
    expect(marginWarning(statement({ profit: null }), null)).toBeNull();
    expect(marginWarning(statement({ net: null }), null)).toBeNull();
  });
});

describe('series', () => {
  const days = [
    { from: '2026-12-01', statement: statement({ net: 100, spend: 50 }) },
    { from: '2026-12-02', statement: statement({ net: 100, spend: 0 }) },
    { from: '2026-12-03', statement: statement({ net: null, spend: 50 }) },
    { from: '2026-12-04', statement: statement({ net: 100, spend: 50 }) },
  ];
  it('ROAS is null on a day without spend or with Unknown sales', () => {
    expect(roasSeries(days).map((d) => d.value)).toEqual([2, null, null, 2]);
  });
  it('cumulative sales stop at the first Unknown day', () => {
    expect(cumulative(days).map((d) => d.netRevenue)).toEqual([100, 200, null, null]);
  });
});

describe('health rollup', () => {
  const parts = [part('margin', 26, 30), part('adEfficiency', 72, 25), part('cash', 40, 15), part('delivery', null, 15), part('dataCoverage', 50, 15)];
  it('rolls five parts into three groups; a group with no counted part is null', () => {
    expect(healthGroups(parts).map((g) => [g.key, g.score])).toEqual([['profitability', 26], ['ads', 72], ['operations', 45]]);
    expect(healthGroups([part('margin', null, 30)])[0]!.score).toBeNull();
  });
  it('names the strongest and weakest counted part', () => {
    expect(strongestAndRisk(parts)).toMatchObject({ strongest: { key: 'adEfficiency' }, mainRisk: { key: 'margin' } });
    expect(strongestAndRisk([part('margin', 40, 30)])).toEqual({ strongest: null, mainRisk: null });
  });
  it('labels by score and change; no score, no label; no previous period, no delta', () => {
    expect(healthLabel(44, 9)).toBe('Growing strong');
    expect(healthLabel(44, -6)).toBe('Slipping');
    expect(healthLabel(80, null)).toBe('Healthy');
    expect(healthLabel(30, 0)).toBe('Needs attention');
    expect(healthLabel(null, 9)).toBeNull();
    expect(healthDelta(statement(), null, null)).toBeNull();
  });
});

describe('platform claim', () => {
  it('shows claims as a share of store sales, only for platforms in the store currency, never summed as revenue', () => {
    const claim = platformClaim({ storeCurrency: 'USD', storeSales: 1000, providers: [{ provider: 'META', currency: 'USD', claimedValue: 700 }, { provider: 'GOOGLE_ADS', currency: 'USD', claimedValue: 340 }, { provider: 'TIKTOK', currency: 'EUR', claimedValue: 50 }, { provider: 'X', currency: 'USD', claimedValue: null }] });
    expect(claim).toMatchObject({ claimed: 1040, percentOfStoreSales: 104, overClaim: true, unavailable: ['TIKTOK', 'X'] });
  });
  it('is Unknown when no platform reports in the store currency or store sales are Unknown', () => {
    expect(platformClaim({ storeCurrency: 'USD', storeSales: 1000, providers: [{ provider: 'META', currency: 'EUR', claimedValue: 5 }] })).toMatchObject({ claimed: null, percentOfStoreSales: null });
    expect(platformClaim({ storeCurrency: 'USD', storeSales: null, providers: [{ provider: 'META', currency: 'USD', claimedValue: 5 }] })).toMatchObject({ claimed: 5, percentOfStoreSales: null });
  });
});

it('compares what platforms claim with sales with VAT, also for a store that counts without it (docs/SALES_WITHOUT_TAX.md)', () => {
  const statement = (netRevenue: number | null, taxInPrices?: number | null) => ({ revenue: { netRevenue: { amount: netRevenue }, ...(taxInPrices === undefined ? {} : { taxInPrices: { amount: taxInPrices } }) } }) as never;
  // 100,000 without VAT and 14,000 of VAT: a claim of 105,000 is under the 114,000 the customers paid.
  expect(salesWithVat(statement(100_000, 14_000))).toBe(114_000);
  expect(salesWithVat(statement(100_000))).toBe(100_000);
  expect(salesWithVat(statement(100_000, null))).toBeNull();
  expect(salesWithVat(statement(null, 14_000))).toBeNull();
  const claim = platformClaim({ storeCurrency: 'EGP', storeSales: 114_000, vatAddedBack: true, providers: [{ provider: 'META', currency: 'EGP', claimedValue: 105_000 }] });
  expect(claim).toMatchObject({ percentOfStoreSales: 92.1, overClaim: false, note: expect.stringContaining('added back') });
});
