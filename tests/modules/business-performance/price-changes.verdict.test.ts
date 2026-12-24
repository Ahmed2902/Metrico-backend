import { describe, expect, it } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { evaluatePriceChange, priceChangeWindow, type OrderOutcomeDay, type PriceChangeInput, type VariantDay } from '../../../src/modules/business-performance/price-changes.js';

const CHANGED = '2026-03-10';
const DAYS = 28;
// 28 days after the change end on 7 April. That day is 21 days old on 28 April, so 27 April is the last complete day of a settled window.
const SETTLED = '2026-04-27';
const NOT_SETTLED = '2026-04-26';

/** One day of one side: units ordered, cancelled, refunded and brought back by the courier, and profit per unit that still counts. */
interface Day { ordered: number; cancelled?: number; refunded?: number; cameBack?: number; profitPerUnit: number }

const soldDay = ({ ordered, cancelled = 0, refunded = 0, profitPerUnit }: Day): VariantDay => {
  const units = ordered - cancelled;
  const kept = units - refunded;
  return { units, refundedUnits: refunded, netRevenue: kept * 100, profit: kept * profitPerUnit, pendingLines: 0, revenueUnknownLines: 0, costUnknownLines: 0, unplacedRefundLines: 0, listTotal: units * 100, discountTotal: 0 };
};
const outcomeDay = ({ ordered, cancelled = 0, refunded = 0, cameBack = 0 }: Day): OrderOutcomeDay => ({ orderedUnits: ordered, removedUnits: cancelled + refunded, lostUnits: cancelled + refunded + cameBack });

function evaluate(before: Day | null, after: Day, lastCompleteDay: string) {
  const window = priceChangeWindow(CHANGED, lastCompleteDay, []);
  const days = new Map<string, VariantDay>();
  const outcomes = new Map<string, OrderOutcomeDay>();
  for (let i = 0; i < window.days; i += 1) {
    for (const [from, day] of [[window.before.from, before], [window.after.from, after]] as const) {
      if (!day) continue;
      days.set(addDateDays(from, i), soldDay(day));
      outcomes.set(addDateDays(from, i), outcomeDay(day));
    }
  }
  const input: PriceChangeInput = {
    change: { id: 'c', variantId: 'v', productId: 'p', changedOn: CHANGED, oldPrice: 100, newPrice: 120, source: 'SHOPIFY' },
    window, currency: 'EGP', days, outcomes, outOfStock: new Set(), firstSaleDay: null, lastSaleDay: null, firstOrderDay: null, adSpend: null, otherUnits: new Map(), siblingChangeDays: [],
  };
  return evaluatePriceChange(input);
}

describe('a better result while recent orders can still be cancelled or refunded', () => {
  // 10 ordered a day, 2 cancelled: 8 sold at 10 profit = 80 a day. 56 of 280 were lost: 20%.
  const before: Day = { ordered: 10, cancelled: 2, profitPerUnit: 10 };

  it('is not called better when it only is because the cancellations have not come in yet', () => {
    // After: 10 a day, none cancelled yet: 100 a day. The 20 more is over two standard errors, 2 x sqrt((22400 + 28000) / 784) = 16.0.
    // With 20% still to be lost: 280 - 56 = 224 units, 2240 / 28 = 80 a day, exactly what it was before.
    const after: Day = { ordered: 10, profitPerUnit: 10 };
    const early = evaluate(before, after, NOT_SETTLED);
    expect(early).toMatchObject({ windowDays: DAYS, verdict: 'NO_CLEAR_CHANGE', before: { units: 224, profitPerDay: 80 }, after: { to: '2026-04-07', units: 280, profitPerDay: 100 }, change: { profitPerDay: 20, profitTotal: 560 } });
    expect(early.message).toBe('Profit looks higher since the price went from EGP 100.00 to EGP 120.00: EGP 80.00 a day before and EGP 100.00 a day after. Recent orders can still be cancelled or refunded, so this is not certain yet.');
    // One day later the last day after the change is 21 days old and the figures are taken as they are.
    expect(evaluate(before, after, SETTLED).verdict).toBe('BETTER');
  });

  it('stays better when it is so even after losing the same share', () => {
    // 200 a day; 160 a day after losing 20%, against 80. Two standard errors: 2 x sqrt((22400 + 224 x 400) / 784) = 23.9.
    expect(evaluate(before, { ordered: 10, profitPerUnit: 20 }, NOT_SETTLED)).toMatchObject({ verdict: 'BETTER', after: { profitPerDay: 200 } });
  });

  it('takes off only what has not been lost yet, and never less than nothing', () => {
    // Already 2 of 10 lost: 8 x 13 = 104 a day, nothing more to take off. Two standard errors: 2 x sqrt((22400 + 224 x 169) / 784) = 17.5 < 24.
    expect(evaluate(before, { ordered: 10, cancelled: 2, profitPerUnit: 13 }, NOT_SETTLED).verdict).toBe('BETTER');
    // 3 of 10 lost, more than the share: 7 x 15 = 105 a day stays 105. Two standard errors: 2 x sqrt((22400 + 196 x 225) / 784) = 18.4 < 25.
    expect(evaluate(before, { ordered: 10, cancelled: 3, profitPerUnit: 15 }, NOT_SETTLED).verdict).toBe('BETTER');
    // 1 of 10 lost: 9 x 11.2 = 100.8 a day is 20.8 more, over 2 x sqrt((22400 + 252 x 125.44) / 784) = 16.6. One more a day is still to
    // be lost: 8 x 11.2 = 89.6 is 9.6 more, under 2 x sqrt((22400 + 224 x 125.44) / 784) = 16.1.
    const oneLost: Day = { ordered: 10, cancelled: 1, profitPerUnit: 11.2 };
    expect([evaluate(before, oneLost, NOT_SETTLED).verdict, evaluate(before, oneLost, SETTLED).verdict]).toEqual(['NO_CLEAR_CHANGE', 'BETTER']);
  });

  it('counts refunded units like cancelled ones', () => {
    // 10 sold, 2 refunded, 8 x 10 = 80 a day: again 20%, so 100 a day becomes 80.
    const refunds: Day = { ordered: 10, refunded: 2, profitPerUnit: 10 };
    expect([NOT_SETTLED, SETTLED].map((day) => evaluate(refunds, { ordered: 10, profitPerUnit: 10 }, day).verdict)).toEqual(['NO_CLEAR_CHANGE', 'BETTER']);
  });

  it('counts parcels that came back, on both sides, although they still count as sold', () => {
    // 10 sold a day at 8 = 80 a day, 2 of them came back: 20%.
    const returns: Day = { ordered: 10, cameBack: 2, profitPerUnit: 8 };
    // None back yet: 100 a day becomes 80.
    expect([NOT_SETTLED, SETTLED].map((day) => evaluate(returns, { ordered: 10, profitPerUnit: 10 }, day).verdict)).toEqual(['NO_CLEAR_CHANGE', 'BETTER']);
    // Two already back are still inside the 100 a day, so they still have to come off: 80 again.
    expect(evaluate(returns, { ordered: 10, cameBack: 2, profitPerUnit: 10 }, NOT_SETTLED).verdict).toBe('NO_CLEAR_CHANGE');
    // Five back is known, whatever the share before: 10 x 15 = 150 a day becomes 5 x 15 = 75, under the 80 before.
    expect(evaluate(returns, { ordered: 10, cameBack: 5, profitPerUnit: 15 }, NOT_SETTLED).verdict).toBe('NO_CLEAR_CHANGE');
  });

  it('is not certain either when nothing was ordered before, because the share is unknown and not zero', () => {
    const after: Day = { ordered: 10, profitPerUnit: 10 };
    expect([NOT_SETTLED, SETTLED].map((day) => evaluate(null, after, day).verdict)).toEqual(['NO_CLEAR_CHANGE', 'BETTER']);
  });

  it('leaves a worse result as it is: later cancellations can only lower it further', () => {
    // 80 a day before, 5 x 10 = 50 after. Two standard errors: 2 x sqrt((22400 + 14000) / 784) = 13.6.
    expect(evaluate(before, { ordered: 5, profitPerUnit: 10 }, NOT_SETTLED).verdict).toBe('WORSE');
  });
});

describe('the wording of no clear change', () => {
  it('says about the same under 10%, and too small to be sure when it could be chance', () => {
    // 5 x 20 = 100 a day against 5 x 21.9 = 109.5: 9.5%.
    expect(evaluate({ ordered: 5, profitPerUnit: 20 }, { ordered: 5, profitPerUnit: 21.9 }, SETTLED)).toMatchObject({
      verdict: 'NO_CLEAR_CHANGE', message: 'Profit is about the same since the price went from EGP 100.00 to EGP 120.00: EGP 100.00 a day before and EGP 109.50 a day after.',
    });
    // 20 a day against 24: 20%. Two standard errors with 56 units a side: 2 x sqrt((5600 + 56 x 144) / 784) = 8.3.
    expect(evaluate({ ordered: 2, profitPerUnit: 10 }, { ordered: 2, profitPerUnit: 12 }, SETTLED)).toMatchObject({
      verdict: 'NO_CLEAR_CHANGE', message: 'The difference is too small to be sure with this many sales: EGP 20.00 a day before and EGP 24.00 a day after.',
    });
  });
});

describe('false verdicts when the price changed nothing', () => {
  /** A small seeded generator (mulberry32), so the same numbers come out on every run. */
  const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const poisson = (mean: number, random: () => number) => {
    const limit = Math.exp(-mean);
    let k = 0;
    for (let p = random(); p > limit; p *= random()) k += 1;
    return k;
  };
  const RUNS = 4_000;
  const window = priceChangeWindow(CHANGED, SETTLED, []);
  const dates = (from: string) => Array.from({ length: window.days }, (_, i) => addDateDays(from, i));
  const all = [...dates(window.before.from), ...dates(window.after.from)];

  // Two standard errors of a normal count are passed by chance 4.6% of the time. Counts are whole numbers, so 7% leaves room for that.
  it.each([10, 20, 50, 150])('stay at 7% or less with %d units expected on each side', (perSide) => {
    const random = seeded(perSide);
    let judged = 0;
    let wrong = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const days = new Map(all.map((date) => [date, soldDay({ ordered: poisson(perSide / DAYS, random), profitPerUnit: 10 })] as const));
      const { verdict } = evaluatePriceChange({
        change: { id: 'c', variantId: 'v', productId: 'p', changedOn: CHANGED, oldPrice: 100, newPrice: 120, source: 'SHOPIFY' },
        window, currency: 'EGP', days, outcomes: new Map(), outOfStock: new Set(), firstSaleDay: null, lastSaleDay: null, firstOrderDay: null, adSpend: null, otherUnits: new Map(), siblingChangeDays: [],
      });
      if (verdict === 'NOT_ENOUGH_SALES') continue;
      judged += 1;
      if (verdict !== 'NO_CLEAR_CHANGE') wrong += 1;
    }
    expect(judged).toBeGreaterThan(RUNS / 3);
    // Of the changes that got a verdict, so changes with too few sales do not make the rate look better.
    expect(wrong / judged).toBeLessThanOrEqual(0.07);
  }, 30_000);
});
