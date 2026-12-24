import { describe, expect, it } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { cashForecast, type CashForecastInput, type CashOrder, type CashStockPayment } from '../../../src/modules/business-performance/cash-forecast.js';

/**
 * Rules that hold for every store, over random ones: courier or not, both payment methods, refunds, late payments, unknown
 * amounts. The same seed gives the same stores.
 */
const randomFrom = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n;
type Random = ReturnType<typeof randomFrom>;
const OLDEST_DAYS = 60;
const pick = <T>(random: Random, ...options: T[]) => options[random(options.length)]!;
const cents = (random: Random, max: number) => random(max * 100) / 100;

function store(random: Random, known: boolean): CashForecastInput {
  const today = addDateDays('2026-03-01', random(60));
  const unknown = () => !known && random(40) === 0;
  const courier = random(2) === 0;
  const amounts = (max: number, from: string, days: number, chance = 1) =>
    new Map(Array.from({ length: days }, (_, i) => [addDateDays(from, i), unknown() ? null : random(chance) === 0 ? cents(random, max) : 0] as const));
  const orders = Array.from({ length: random(120) }, (): CashOrder => {
    const date = addDateDays(today, -random(OLDEST_DAYS));
    const total = cents(random, 900);
    const delivered = addDateDays(date, random(8));
    return {
      date,
      method: pick(random, 'COD', 'CARD'),
      receipt: unknown() ? null : total,
      refunded: random(8) === 0 ? total / 2 : 0,
      costs: unknown() ? null : cents(random, 60),
      delivery: courier ? pick(random, { state: 'DELIVERED' as const, date: delivered < today ? delivered : today }, { state: 'NOT_COLLECTED' as const, date: null }, { state: 'ON_THE_WAY' as const }, { state: 'NO_PARCEL_YET' as const }, null) : null,
    };
  });
  const from = addDateDays(today, -28);
  const refunds = amounts(80, from, 28, 4);
  const ads = amounts(300, from, 28);
  const fixed = amounts(200, today, 100);
  const oneOffs = amounts(3000, today, 100, 20);
  const on = (map: Map<string, number | null>) => (date: string) => (map.has(date) ? map.get(date)! : 0);
  return {
    today,
    weeks: 4 + random(10),
    opening: cents(random, 40_000) - 5000,
    lowCashLevel: pick(random, null, 1000),
    delays: { cod: random(20), card: random(6) },
    collection: courier ? { rate: random(101) / 100, transitDays: random(6) } : null,
    firstOrderDate: '2025-01-01',
    orders,
    refundsOn: on(refunds),
    adSpendOn: on(ads),
    adSpendChangePercent: pick(random, 0, -100, 25),
    fixedCostsOn: on(fixed),
    oneOffsOn: on(oneOffs),
    stock: Array.from({ length: random(8) }, (): CashStockPayment => ({ purchaseId: 'p', supplierName: 'Nile', label: 'BALANCE', dueDate: addDateDays(today, random(120) - 15), amount: unknown() ? null : cents(random, 4000), suggested: random(2) === 0 })),
  };
}
const stores = (seed: number, runs: number, known: boolean, check: (input: CashForecastInput, random: Random, name: string) => void) => {
  const random = randomFrom(seed);
  for (let run = 0; run < runs; run += 1) check(store(random, known), random, `store ${run}`);
};
type Week = ReturnType<typeof cashForecast>['weeks'][number];
/** Every amount is rounded on its own, so a sum of n of them can be n halves of a cent off. */
const near = (actual: number | null, parts: Array<number | null>, name: string) => {
  if (parts.some((p) => p === null)) return void expect(actual, name).toBeNull();
  expect(actual, name).not.toBeNull();
  expect(Math.abs(actual! - (parts as number[]).reduce((s, v) => s + v, 0)), name).toBeLessThanOrEqual(0.005 * (parts.length + 1) + 1e-6);
};
const totals = (input: CashForecastInput) => {
  const { weeks } = cashForecast(input);
  return (['cod', 'card'] as const).map((line) => weeks.reduce((s, w) => s + w.in[line]!, 0)).concat((['stock', 'shippingAndFees'] as const).map((line) => weeks.reduce((s, w) => s + w.out[line]!, 0)));
};
const sameTotals = (a: CashForecastInput, b: CashForecastInput, name: string) => {
  const [one, other] = [totals(a), totals(b)];
  one.forEach((value, i) => expect(Math.abs(value - other[i]!), `${name} line ${i}`).toBeLessThanOrEqual(0.005 * 2 * a.weeks + 1e-6));
};

describe('cash forecast rules, over random stores', () => {
  it('each week adds up, starts where the last one ended, and is unknown exactly when a part is', () => {
    let nulls = 0;
    const check = (input: CashForecastInput, _random: Random, name: string) => {
      const { weeks } = cashForecast(input);
      expect(weeks).toHaveLength(input.weeks);
      expect(weeks[0]!.opening).toBeCloseTo(input.opening!, 2);
      weeks.forEach((w: Week, i) => {
        near(w.in.total, [w.in.cod, w.in.card], name);
        near(w.out.total, [w.out.adSpend, w.out.stock, w.out.shippingAndFees, w.out.refunds, w.out.fixedCosts, w.out.oneOffs], name);
        near(w.net, [w.in.total, w.out.total === null ? null : -w.out.total], name);
        near(w.closing, [w.opening, w.net], name);
        if (i > 0) {
          expect(w.opening, name).toBe(weeks[i - 1]!.closing);
          expect(w.from, name).toBe(addDateDays(weeks[i - 1]!.to, 1));
        }
        if (w.out.stock !== null) near(w.out.stock, w.stockPayments.map((p) => p.amount), name);
        if (w.closing === null) nulls += 1;
      });
    };
    stores(21, 200, true, check);
    expect(nulls).toBe(0);
    stores(22, 200, false, check);
    expect(nulls).toBeGreaterThan(100);
  });

  it('another day for one supplier payment, delivery or older order never changes the total over all weeks', () => {
    let moved = 0;
    stores(23, 200, true, (input, random, name) => {
      const { end } = cashForecast(input);
      const days = (Date.parse(end) - Date.parse(input.today)) / 86_400_000;
      const inside = () => addDateDays(input.today, random(days + 1));
      // Supplier payment: any two days inside the weeks.
      const pay = (dueDate: string): CashForecastInput => ({ ...input, stock: [...input.stock, { purchaseId: 'x', supplierName: null, label: 'OTHER', dueDate, amount: 1234.56, suggested: false }] });
      sameTotals(pay(inside()), pay(inside()), name);
      // An order from before the 28 days of the pace, so only its payout day moves.
      const old = (daysAgo: number): CashForecastInput => ({ ...input, delays: { ...input.delays, card: 60 }, orders: [...input.orders!, { date: addDateDays(input.today, -daysAgo), method: 'CARD', receipt: 777.7, refunded: 0, costs: 12.3, delivery: null }] });
      if (days >= 31) {
        sameTotals(old(29 + random(31)), old(29 + random(31)), name);
        moved += 1;
      }
      // The day a parcel was delivered.
      const delivered = (daysAgo: number): CashForecastInput => ({ ...input, delays: { ...input.delays, cod: 14 }, collection: { rate: 0.8, transitDays: 3 }, orders: [...input.orders!, { date: addDateDays(input.today, -20), method: 'COD', receipt: 500, refunded: 0, costs: 9, delivery: { state: 'DELIVERED', date: addDateDays(input.today, -daysAgo) } }] });
      sameTotals(delivered(random(15)), delivered(random(15)), name);
    });
    expect(moved).toBeGreaterThan(100);
  });

  it('an amount that becomes unknown never changes a week before its own, and makes the balance unknown from there on', () => {
    stores(24, 200, true, (input, random, name) => {
      const before = cashForecast(input);
      const at = random(input.weeks);
      const { from, to } = before.weeks[at]!;
      const date = addDateDays(from, random((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1));
      const gone = (read: (d: string) => number | null) => (d: string) => (d === date ? null : read(d));
      for (const after of [
        cashForecast({ ...input, fixedCostsOn: gone(input.fixedCostsOn) }),
        cashForecast({ ...input, oneOffsOn: gone(input.oneOffsOn) }),
        cashForecast({ ...input, stock: [...input.stock, { purchaseId: 'x', supplierName: null, label: 'OTHER', dueDate: date, amount: null, suggested: false }] }),
      ]) {
        expect(after.weeks.slice(0, at), name).toEqual(before.weeks.slice(0, at));
        expect(after.weeks.slice(at).every((w) => w.closing === null), name).toBe(true);
        expect(after.weeks[at]!.opening, name).toBe(before.weeks[at]!.opening);
      }
    });
  });
});
