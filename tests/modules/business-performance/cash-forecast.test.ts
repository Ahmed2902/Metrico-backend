import { describe, expect, it } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { cashForecast, judge, paceDates, type CashForecastInput, type CashOrder } from '../../../src/modules/business-performance/cash-forecast.js';

const TODAY = '2026-03-10';
const order = (date: string, over: Partial<CashOrder> = {}): CashOrder => ({ date, method: 'COD', receipt: 100, refunded: 0, costs: 10, delivery: null, ...over });
const daily = (over: Partial<CashOrder> = {}) => Array.from({ length: 28 }, (_, i) => order(addDateDays(TODAY, i - 28), over));
const base: CashForecastInput = {
  today: TODAY, weeks: 4, opening: 1000, lowCashLevel: null, delays: { cod: 7, card: 2 }, collection: null, firstOrderDate: '2025-01-01', orders: [],
  refundsOn: () => 0, adSpendOn: () => 0, adSpendChangePercent: 0, fixedCostsOn: () => 0, oneOffsOn: () => 0, stock: [],
};
const run = (over: Partial<CashForecastInput> = {}) => cashForecast({ ...base, ...over });
const column = (r: ReturnType<typeof run>, pick: (w: ReturnType<typeof run>['weeks'][number]) => number | null) => r.weeks.map(pick);
const NONE = [null, null, null, null];

describe('cash forecast: what is not known', () => {
  it('a payout delay nobody entered leaves that line and its costs unknown, and the other line known', () => {
    const r = run({ delays: { cod: null, card: 2 }, orders: [...daily(), ...daily({ method: 'CARD' })] });
    expect(r.gaps).toMatchObject({ codDelay: true, cardDelay: false });
    expect(column(r, (w) => w.in.cod)).toEqual(NONE);
    expect(column(r, (w) => w.in.card)).toEqual([400, 700, 700, 700]);
    expect(column(r, (w) => w.out.shippingAndFees)).toEqual(NONE);
    expect(column(r, (w) => w.in.total)).toEqual(NONE);
    expect(r.verdict.state).toBe('UNKNOWN');
  });

  it('a delay of 0 days is a real answer', () => {
    // Paid the same day: no order of the past is still owed, and 11 to 14 March bring 4 x 100.
    expect(column(run({ delays: { cod: 0, card: null }, orders: daily() }), (w) => w.in.cod)).toEqual([400, 700, 700, 700]);
  });

  it('one order nobody can place leaves both lines unknown, but not one without money', () => {
    const unknown = run({ orders: [...daily(), order('2026-03-08', { method: null })] });
    expect(unknown.gaps.ordersWithoutMethod).toBe(1);
    expect(column(unknown, (w) => w.in.cod)).toEqual(NONE);
    expect(column(unknown, (w) => w.in.card)).toEqual(NONE);
    expect(run({ orders: [...daily(), order('2026-03-08', { method: null, receipt: 0 })] }).weeks[0]!.in.cod).toBe(500);
    expect(run({ orders: [order('2026-03-08', { method: null, receipt: null })] }).gaps.ordersWithoutMethod).toBe(1);
  });

  it('with a courier and no known delivery rate, cash on delivery is unknown, never 100%', () => {
    const r = run({ orders: daily({ delivery: { state: 'ON_THE_WAY' } }), collection: { rate: null, transitDays: 3 } });
    expect(r.gaps.deliveryRate).toBe(true);
    expect(column(r, (w) => w.in.cod)).toEqual(NONE);
    expect(run({ orders: daily({ delivery: { state: 'ON_THE_WAY' } }), collection: { rate: 0.9, transitDays: null } }).gaps.deliveryRate).toBe(true);
    // A store that sells by card only is not asked for it.
    expect(run({ orders: daily({ method: 'CARD' }), collection: { rate: null, transitDays: null } })).toMatchObject({ gaps: { deliveryRate: false }, verdict: { state: 'OK' } });
  });

  it('fewer than 3 full days of sales project nothing; booked costs and stock are still shown', () => {
    const r = run({ firstOrderDate: '2026-03-08', orders: [order('2026-03-08'), order('2026-03-09')], fixedCostsOn: () => 1, adSpendOn: () => 5 });
    expect(r.gaps.salesHistory).toBe(true);
    expect(column(r, (w) => w.in.cod)).toEqual(NONE);
    expect(column(r, (w) => w.out.adSpend)).toEqual(NONE);
    expect(column(r, (w) => w.out.fixedCosts)).toEqual([5, 7, 7, 7]);
    expect(run({ firstOrderDate: null }).gaps.salesHistory).toBe(true);
  });

  it('a young store is averaged over its own days, not over 28', () => {
    // First order 6 March: 4 full days (6 to 9 March), 400 in all, 100 a day.
    const orders = ['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09'].map((d) => order(d, { method: 'CARD' }));
    expect(paceDates(TODAY, '2026-03-06')).toEqual(['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09']);
    expect(run({ firstOrderDate: '2026-03-06', orders }).weeks[1]!.in.card).toBe(700);
  });

  it('too many orders to read is unknown, not a part of them', () => {
    const r = run({ orders: null });
    expect(r.gaps).toMatchObject({ tooManyOrders: true, salesHistory: false });
    expect(column(r, (w) => w.in.card)).toEqual(NONE);
    expect(column(r, (w) => w.out.refunds)).toEqual([0, 0, 0, 0]);
  });

  it('a delivery without a date leaves the weeks it can fall in unknown, and the later ones known', () => {
    // Today + 7 days is 17 March, so the first two weeks are open.
    const r = run({ collection: { rate: 0.8, transitDays: 3 }, orders: [order('2026-02-01', { delivery: { state: 'DELIVERED', date: null } })] });
    expect(column(r, (w) => w.in.cod)).toEqual([null, null, 0, 0]);
    expect(column(r, (w) => w.out.shippingAndFees)).toEqual([null, null, 0, 0]);
  });

  it('an order total that is not known turns the pace unknown from its first payout on', () => {
    const r = run({ orders: [...daily({ method: 'CARD', costs: 0 }).slice(0, 20), order('2026-03-04', { method: 'CARD', receipt: null, costs: 0 })] });
    expect(r.gaps.ordersWithoutTotal).toBe(1);
    expect(column(r, (w) => w.in.card)).toEqual(NONE);
  });

  it('counts an unknown cost only while it matters', () => {
    const old = order('2026-02-01', { costs: null });
    expect(run({ orders: [old] }).gaps.ordersWithoutCosts.OTHER).toBe(0);
    expect(run({ orders: [order('2026-03-01', { costs: null })] }).gaps.ordersWithoutCosts.OTHER).toBe(1);
  });
});

describe('cash forecast: orders with a courier', () => {
  const collection = { rate: 0.5, transitDays: 3 };
  it('an old order without a parcel is not expected again; a recent one is, on the usual days', () => {
    const r = run({ collection, orders: [order('2026-02-01', { delivery: { state: 'NO_PARCEL_YET' } })] });
    expect(column(r, (w) => w.in.cod)).toEqual([0, 0, 0, 0]);
    // 9 March + 3 + 7 = 19 March at 50, and the pace: 100 on one Monday in four = 25 a Monday, from 16 + 10 = 26 March at 12.50.
    const recent = run({ collection, orders: [order('2026-03-09', { delivery: { state: 'NO_PARCEL_YET' } })] });
    expect(column(recent, (w) => w.in.cod)).toEqual([0, 50, 12.5, 12.5]);
  });

  it('an order from before the courier was connected is assumed, in full', () => {
    // 3 February is outside the pace. 40 days' delay: paid on 15 March.
    expect(column(run({ collection, delays: { cod: 40, card: null }, orders: [order('2026-02-03')] }), (w) => w.in.cod)).toEqual([0, 100, 0, 0]);
  });

  it('a rate of 0 collects nothing and still pays the parcels', () => {
    const r = run({ collection: { rate: 0, transitDays: null }, orders: daily({ delivery: { state: 'ON_THE_WAY' } }) });
    expect(column(r, (w) => w.in.cod)).toEqual([0, 0, 0, 0]);
    expect(r.weeks[1]!.out.shippingAndFees).toBeGreaterThan(0);
  });
});

describe('cash forecast: shape', () => {
  it('answers the asked number of weeks, Sunday to Saturday, without a gap', () => {
    const { weeks } = run({ weeks: 13 });
    expect(weeks).toHaveLength(13);
    for (let i = 1; i < weeks.length; i += 1) {
      expect(weeks[i]!.from).toBe(addDateDays(weeks[i - 1]!.to, 1));
      expect(new Date(`${weeks[i]!.from}T00:00:00Z`).getUTCDay()).toBe(0);
      expect(weeks[i]!.to).toBe(addDateDays(weeks[i]!.from, 6));
      expect(weeks[i]!.opening).toBe(weeks[i - 1]!.closing);
    }
  });

  it('never answers -0, and the lowest week is the first one of equals', () => {
    const r = run({ opening: 0 });
    expect(Object.is(r.weeks[0]!.closing, 0)).toBe(true);
    expect(r.lowest).toEqual({ week: '2026-03-10', closing: 0 });
    expect(r.verdict.state).toBe('OK');
  });

  it('a closing of exactly 0 is not below zero, and below zero comes before below the level', () => {
    const week = (from: string, closing: number) => ({ from, closing });
    expect(judge([week('a', 0)], null).verdict.state).toBe('OK');
    expect(judge([week('a', 50), week('b', -1)], 100).verdict).toEqual({ state: 'BELOW_ZERO', week: 'b', shortBy: 1 });
    expect(judge([week('a', 50), week('b', 20)], 100).verdict).toEqual({ state: 'BELOW_LEVEL', week: 'a', shortBy: 80 });
  });

  it('judges the known weeks, and is unknown only when none of them is short', () => {
    const week = (from: string, closing: number | null) => ({ from, closing });
    expect(judge([week('a', 50), week('b', null)], 100)).toEqual({ lowest: { week: 'a', closing: 50 }, verdict: { state: 'BELOW_LEVEL', week: 'a', shortBy: 50 } });
    expect(judge([week('a', -1), week('b', null)], null)).toEqual({ lowest: { week: 'a', closing: -1 }, verdict: { state: 'BELOW_ZERO', week: 'a', shortBy: 1 } });
    // Exactly at the level is not short, so what is left is an unknown week.
    expect(judge([week('a', 100), week('b', null)], 100)).toEqual({ lowest: null, verdict: { state: 'UNKNOWN', week: null, shortBy: null } });
    expect(judge([week('a', null)], 100).verdict.state).toBe('UNKNOWN');
  });
});
