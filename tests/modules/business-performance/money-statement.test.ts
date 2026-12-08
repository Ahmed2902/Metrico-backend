import { describe, expect, it } from 'vitest';

import {
  AD_PROVIDERS,
  bucketKey,
  buildMoneyStatement,
  knownValue,
  lineChange,
  measure,
  unknownValue,
  weekStart,
  type DayMoney,
  type Line,
  type Measure,
  type OrderMoney,
  type Statement,
} from '../../../src/modules/business-performance/money-statement.js';

const order = (date: string, over: Partial<OrderMoney> = {}): OrderMoney => ({
  date,
  grossSales: knownValue(1000),
  discounts: knownValue(100),
  refunds: knownValue(0),
  shippingCharged: knownValue(50),
  shippingCost: knownValue(50),
  shippingSource: 'SHOPIFY_SHIPPING_CHARGE',
  cogsUnit: knownValue(300),
  cogsCustom: measure(),
  paymentFeesActual: measure(),
  paymentFeesEstimated: knownValue(20),
  otherCosts: {},
  otherCostsUnknown: 0,
  otherCostsTotal: 0,
  ...over,
});
const day = (date: string, over: Partial<DayMoney> = {}): DayMoney => ({
  date,
  adSpend: [],
  fixed: 0,
  oneOff: 0,
  returnLoss: 0,
  returnLossPending: 0,
  fixedUnavailable: 0,
  oneOffUnavailable: 0,
  returnLossUnknown: 0,
  ...over,
});
const build = (orders: OrderMoney[], days: DayMoney[] = [], extra: { from?: string; to?: string; groupBy?: 'day' | 'week' | 'month'; noAdChannels?: boolean } = {}) =>
  buildMoneyStatement({ from: extra.from ?? '2026-03-01', to: extra.to ?? '2026-03-03', groupBy: extra.groupBy ?? 'day', orders, days, noAdChannels: extra.noAdChannels ?? false });

describe('money statement ad channel connection', () => {
  it('says which channels have an account, so "no spend" and "not connected" are not confused', () => {
    const { total } = buildMoneyStatement({ from: '2026-03-01', to: '2026-03-03', groupBy: 'day', orders: [order('2026-03-01')], days: [], noAdChannels: false, connectedChannels: ['META'] });
    expect(total.adSpend.byChannel.META.connection).toBe('CONNECTED');
    expect(total.adSpend.byChannel.TIKTOK.connection).toBe('NOT_CONNECTED');
    expect(total.adSpend.byChannel.GOOGLE_ADS.connection).toBe('NOT_CONNECTED');
  });

  it('is UNKNOWN when the caller cannot say, never a guess', () => {
    const { total } = buildMoneyStatement({ from: '2026-03-01', to: '2026-03-03', groupBy: 'day', orders: [order('2026-03-01')], days: [], noAdChannels: false, connectedChannels: null });
    expect(AD_PROVIDERS.map((p) => total.adSpend.byChannel[p].connection)).toEqual(['UNKNOWN', 'UNKNOWN', 'UNKNOWN']);
  });
});

describe('money statement (AHM-184)', () => {
  it('adds up: revenue, contribution and net profit are exact sums of the lines', () => {
    const { total } = build(
      [order('2026-03-01'), order('2026-03-02', { refunds: knownValue(200) }), order('2026-03-03')],
      [
        day('2026-03-01', { adSpend: [{ provider: 'META', amount: 120, unavailable: 0 }, { provider: 'TIKTOK', amount: 30, unavailable: 0 }], fixed: 33.33, oneOff: 10, returnLoss: 15 }),
        day('2026-03-02', { adSpend: [{ provider: 'GOOGLE_ADS', amount: 45.5, unavailable: 0 }], fixed: 33.33 }),
        day('2026-03-03', { fixed: 33.34 }),
      ],
    );
    expect(total.revenue.grossSales.amount).toBe(3000);
    expect(total.revenue.discounts.amount).toBe(300);
    expect(total.revenue.refunds.amount).toBe(200);
    expect(total.revenue.netRevenue.amount).toBe(2500);
    expect(total.adSpend.amount).toBe(195.5);
    expect(total.adSpend.byChannel.META.amount).toBe(120);
    expect(total.fixedCosts.amount).toBe(100);
    // 2500 + 150 - 900 - 150 - 60 - 15 - 0 = 1525 ; - 195.5 = 1329.5 ; - 100 - 10 = 1219.5
    expect(total.contributionBeforeAds.amount).toBe(1525);
    expect(total.contributionAfterAds.amount).toBe(1329.5);
    expect(total.netProfit.amount).toBe(1219.5);
    expect(total.netProfit.state).toBe('KNOWN');
    expect(total.shippingProfitLoss.amount).toBe(0);
  });

  it('a missing input is Unknown, not zero, and it lowers the coverage', () => {
    const { total } = build([order('2026-03-01'), order('2026-03-02', { paymentFeesEstimated: unknownValue() }), order('2026-03-03')]);
    expect(total.costs.paymentFees.state).toBe('PARTIAL');
    expect(total.costs.paymentFees.amount).toBeNull();
    expect(total.costs.paymentFees.knownAmount).toBe(40);
    expect(total.costs.paymentFees.coverage).toEqual({ known: 2, total: 3 });
    expect(total.contributionBeforeAds.amount).toBeNull();
    expect(total.netProfit.amount).toBeNull();
    expect(total.netProfit.state).toBe('PARTIAL');
    // The known part still adds up: nothing was read as zero.
    const k = (l: Line) => l.knownAmount;
    expect(total.netProfit.knownAmount).toBeCloseTo(
      k(total.revenue.netRevenue) + k(total.revenue.shippingCharged) - k(total.costs.cogs) - k(total.costs.shippingCost) - k(total.costs.paymentFees) - k(total.costs.returnLoss) - k(total.costs.otherCosts) - k(total.adSpend) - k(total.fixedCosts) - k(total.oneOffExpenses),
      6,
    );
  });

  it('all-unknown cost input is UNKNOWN, with an amount of null and a known amount of 0', () => {
    const { total } = build([order('2026-03-01', { cogsUnit: unknownValue() })]);
    expect(total.costs.cogs.state).toBe('UNKNOWN');
    expect(total.costs.cogs.amount).toBeNull();
    expect(total.costs.cogs.knownAmount).toBe(0);
  });

  it('a period with no orders is a known zero, not Unknown', () => {
    const { total } = build([]);
    expect(total.revenue.netRevenue).toMatchObject({ amount: 0, state: 'KNOWN' });
    expect(total.netProfit.amount).toBe(0);
  });

  it('shows ad spend by channel and flags an account in another currency instead of summing it', () => {
    const { total } = build([order('2026-03-01')], [day('2026-03-01', { adSpend: [{ provider: 'META', amount: 80, unavailable: 1 }] })]);
    expect(total.adSpend.byChannel.META.state).toBe('PARTIAL');
    expect(total.adSpend.byChannel.META.knownAmount).toBe(80);
    expect(total.adSpend.byChannel.TIKTOK.state).toBe('KNOWN');
    expect(total.adSpend.state).toBe('PARTIAL');
    expect(total.netProfit.amount).toBeNull();
  });

  it('no ad channel connected is a known zero with a note', () => {
    const { total } = build([order('2026-03-01')], [], { noAdChannels: true });
    expect(total.adSpend).toMatchObject({ amount: 0, state: 'KNOWN', notes: ['NO_AD_CHANNEL_CONNECTED'] });
  });

  it('a fixed or one-off charge that could not be converted leaves its line Partial', () => {
    const { total } = build([order('2026-03-01')], [day('2026-03-01', { fixed: 10, fixedUnavailable: 1, oneOff: 5, oneOffUnavailable: 1 })]);
    expect(total.fixedCosts).toMatchObject({ amount: null, knownAmount: 10, state: 'PARTIAL' });
    expect(total.oneOffExpenses).toMatchObject({ amount: null, knownAmount: 5, state: 'PARTIAL' });
  });

  it('returned orders without a return-loss figure make return loss Partial', () => {
    const { total } = build([order('2026-03-01')], [day('2026-03-01', { returnLoss: 12, returnLossPending: 8, returnLossUnknown: 2 })]);
    expect(total.costs.returnLoss).toMatchObject({ amount: null, knownAmount: 12, pendingAmount: 8, state: 'PARTIAL' });
  });

  it('keeps other custom costs by category and counts unpriced items as Unknown', () => {
    const { total } = build([order('2026-03-01', { otherCosts: { PACKAGING: 12, MARKETING: 3 }, otherCostsTotal: 3, otherCostsUnknown: 1 })]);
    expect(total.costs.otherCosts.byCategory).toEqual({ PACKAGING: 12, MARKETING: 3 });
    expect(total.costs.otherCosts).toMatchObject({ amount: null, knownAmount: 15, state: 'PARTIAL', coverage: { known: 2, total: 3 } });
  });

  it('groups by day, week (Monday) and month in store-local dates, clipped to the range', () => {
    expect(weekStart('2026-03-01')).toBe('2026-02-23'); // a Sunday belongs to the week that began Monday the 23rd
    expect(weekStart('2026-03-02')).toBe('2026-03-02');
    expect(bucketKey('2026-03-15', 'month')).toBe('2026-03-01');
    const orders = ['2026-02-27', '2026-03-01', '2026-03-02', '2026-03-09', '2026-03-31', '2026-04-01'].map((d) => order(d));
    const week = build(orders, [], { from: '2026-02-27', to: '2026-04-01', groupBy: 'week' });
    expect(week.buckets[0]).toMatchObject({ from: '2026-02-27', to: '2026-03-01' }); // clipped start of the first week
    expect(week.buckets.map((b) => b.statement.orders)).toEqual([2, 1, 1, 0, 0, 2]);
    const month = build(orders, [], { from: '2026-02-27', to: '2026-04-01', groupBy: 'month' });
    expect(month.buckets.map((b) => [b.from, b.to, b.statement.orders])).toEqual([
      ['2026-02-27', '2026-02-28', 1],
      ['2026-03-01', '2026-03-31', 4],
      ['2026-04-01', '2026-04-01', 1],
    ]);
    expect(month.total.orders).toBe(6);
  });

  it('every bucket adds up to the total, for any grouping', () => {
    const orders = ['2026-03-01', '2026-03-04', '2026-03-09', '2026-03-10'].map((d, i) => order(d, { grossSales: knownValue(100 + i * 7.13), refunds: knownValue(i * 1.11) }));
    const days = ['2026-03-01', '2026-03-05', '2026-03-10'].map((d, i) => day(d, { fixed: 10.01 * (i + 1), adSpend: [{ provider: 'META', amount: 3.33 * (i + 1), unavailable: 0 }] }));
    for (const groupBy of ['day', 'week', 'month'] as const) {
      const { buckets, total } = build(orders, days, { from: '2026-03-01', to: '2026-03-12', groupBy });
      const sum = (pick: (s: Statement) => Line) => buckets.reduce((s, b) => s + pick(b.statement).knownAmount, 0);
      expect(sum((s) => s.revenue.netRevenue)).toBeCloseTo(total.revenue.netRevenue.knownAmount, 5);
      expect(sum((s) => s.netProfit)).toBeCloseTo(total.netProfit.knownAmount, 5);
      expect(sum((s) => s.adSpend)).toBeCloseTo(total.adSpend.knownAmount, 5);
    }
  });

  it('property: net profit is always the exact signed sum of its lines, with random known and unknown inputs', () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const m = (): Measure => (rand() < 0.2 ? unknownValue() : knownValue(Math.round(rand() * 100000) / 100));
    for (let run = 0; run < 200; run++) {
      const orders = Array.from({ length: Math.floor(rand() * 8) }, () =>
        order(`2026-03-0${1 + Math.floor(rand() * 3)}`, { grossSales: m(), discounts: m(), refunds: m(), shippingCharged: m(), shippingCost: m(), cogsUnit: m(), cogsCustom: m(), paymentFeesActual: m(), paymentFeesEstimated: m() }),
      );
      const days = ['2026-03-01', '2026-03-02', '2026-03-03'].map((d) =>
        day(d, { fixed: Math.round(rand() * 5000) / 100, oneOff: Math.round(rand() * 2000) / 100, returnLoss: Math.round(rand() * 1000) / 100, adSpend: AD_PROVIDERS.map((provider) => ({ provider, amount: Math.round(rand() * 3000) / 100, unavailable: rand() < 0.1 ? 1 : 0 })) }),
      );
      const { buckets, total } = build(orders, days);
      for (const s of [total, ...buckets.map((b) => b.statement)]) {
        const k = (l: Line) => l.knownAmount;
        const expected =
          k(s.revenue.grossSales) - k(s.revenue.discounts) - k(s.revenue.refunds) + k(s.revenue.shippingCharged) - k(s.costs.cogs) - k(s.costs.shippingCost) - k(s.costs.paymentFees) - k(s.costs.returnLoss) - k(s.costs.otherCosts) - k(s.adSpend) - k(s.fixedCosts) - k(s.oneOffExpenses);
        expect(Math.abs(k(s.netProfit) - expected)).toBeLessThan(1e-4);
        expect(k(s.revenue.netRevenue)).toBeCloseTo(k(s.revenue.grossSales) - k(s.revenue.discounts) - k(s.revenue.refunds), 4);
        // The amount is the known amount exactly when the state is KNOWN, and null otherwise.
        for (const line of [s.revenue.netRevenue, s.contributionBeforeAds, s.contributionAfterAds, s.netProfit, s.costs.cogs, s.adSpend]) {
          if (line.state === 'KNOWN') expect(line.amount).toBe(line.knownAmount);
          else expect(line.amount).toBeNull();
        }
      }
    }
  });

  it('compares with another period and withholds a change when either side is not fully known', () => {
    const a = build([order('2026-03-01')]).total;
    const b = build([order('2026-03-01', { grossSales: knownValue(500) })]).total;
    expect(lineChange(a.revenue.netRevenue, b.revenue.netRevenue)).toEqual({ absolute: 500, percent: expect.any(Number) });
    const partial = build([order('2026-03-01', { grossSales: unknownValue() })]).total;
    expect(lineChange(partial.revenue.netRevenue, b.revenue.netRevenue)).toBeNull();
  });
});
