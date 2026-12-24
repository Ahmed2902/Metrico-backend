import { describe, expect, it } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { cashForecast, type CashForecastInput, type CashOrder } from '../../../src/modules/business-performance/cash-forecast.js';
import { balanceToday, purchaseCash, suggestedCash } from '../../../src/modules/business-performance/cash-stock.js';
import { spreadCharges } from '../../../src/modules/costs/operating-costs.js';
import { buildBuyingPlan, type PlanItem, type PlanSupplier } from '../../../src/modules/inventory/buying-plan.model.js';
import { forecastFor } from '../../../src/modules/inventory/forecast.model.js';
import { balanceRuleOf, followPurchase, paymentsFromTerms, type SupplierTermsValue } from '../../../src/modules/inventory/purchase.model.js';

/**
 * Worked by hand from the contract, not copied from the code. The calendar: 1 March 2026 is a Sunday, so 10 March is a Tuesday
 * and its week ends on Saturday 14 March. History is the 28 days before today.
 */
const TUESDAY = '2026-03-10';
const order = (date: string, over: Partial<CashOrder> = {}): CashOrder => ({ date, method: 'COD', receipt: 100, refunded: 0, costs: 10, delivery: null, ...over });
/** One order like this on each of the 28 days before today. */
const daily = (today: string, over: Partial<CashOrder> | ((date: string) => Partial<CashOrder>) = {}) =>
  Array.from({ length: 28 }, (_, i) => addDateDays(today, i - 28)).map((date) => order(date, typeof over === 'function' ? over(date) : over));
const run = (over: Partial<CashForecastInput> = {}) =>
  cashForecast({
    today: TUESDAY,
    weeks: 4,
    opening: 1000,
    lowCashLevel: null,
    delays: { cod: 7, card: 2 },
    collection: null,
    firstOrderDate: '2025-01-01',
    orders: [],
    refundsOn: () => 0,
    adSpendOn: () => 0,
    adSpendChangePercent: 0,
    fixedCostsOn: () => 0,
    oneOffsOn: () => 0,
    stock: [],
    ...over,
  });
type Result = ReturnType<typeof run>;
const incoming = (r: Result, line: 'cod' | 'card' | 'total') => r.weeks.map((w) => w.in[line]);
const outgoing = (r: Result, line: keyof Result['weeks'][number]['out']) => r.weeks.map((w) => w.out[line]);
const closings = (r: Result) => r.weeks.map((w) => w.closing);
/** One product of a buying plan, and one supplier's group of them. */
const item = (orderBy: string, arrivesBy: string, suggestedUnits: number, unitCost: number | null) => ({ orderBy, arrivesBy, suggestedUnits, unitCost }) as PlanItem;
const supplier = (supplierName: string, terms: Omit<SupplierTermsValue, 'supplierName'> | null, items: PlanItem[]) => ({ supplierName, terms: terms && { supplierName, ...terms }, items }) as PlanSupplier;
const pay = (dueDate: string, amount: number | null, over = {}) => ({ purchaseId: 'p1', supplierName: 'Nile', label: 'BALANCE', dueDate, amount, suggested: false, ...over });

describe('cash forecast, worked by hand', () => {
  it('1. cash on delivery paid 7 days after the order, no courier, today a Tuesday', () => {
    // Orders 3 to 9 March are owed and paid 10 to 16 March. Nothing was ordered today, so nothing is paid on 17 March.
    // Orders from 11 March are the pace, 100 a day, paid from 18 March.
    // Week 10-14: 5 x 100. Week 15-21: 15, 16 owed + 18, 19, 20, 21 pace = 6 x 100. Then 7 x 100.
    // Ads 20 a day from tomorrow: 11-14 is 4 days = 80, then 140 a week. Costs 10 an order, on the same days as the money.
    // Net: 500-80-50 = 370; 600-140-60 = 400; 700-140-70 = 490; 490.
    const r = run({ orders: daily(TUESDAY), adSpendOn: () => 20 });
    expect(r.weeks.map((w) => [w.from, w.to])).toEqual([['2026-03-10', '2026-03-14'], ['2026-03-15', '2026-03-21'], ['2026-03-22', '2026-03-28'], ['2026-03-29', '2026-04-04']]);
    expect(incoming(r, 'cod')).toEqual([500, 600, 700, 700]);
    expect(incoming(r, 'card')).toEqual([0, 0, 0, 0]);
    expect(outgoing(r, 'adSpend')).toEqual([80, 140, 140, 140]);
    expect(outgoing(r, 'shippingAndFees')).toEqual([50, 60, 70, 70]);
    expect(r.weeks.map((w) => w.net)).toEqual([370, 400, 490, 490]);
    expect(r.weeks.map((w) => w.opening)).toEqual([1000, 1370, 1770, 2260]);
    expect(closings(r)).toEqual([1370, 1770, 2260, 2750]);
  });

  it('2. today a Saturday: the first week is one day, with no pace in it', () => {
    // Today 14 March. Orders 7 to 13 March are paid 14 to 20 March: one today, six next week. 21 March would be today's order: none.
    // Ads start tomorrow, so 0 in the first week. Net: 100-10 = 90; 600-140-60 = 400; 700-140-70 = 490.
    const r = run({ today: '2026-03-14', orders: daily('2026-03-14'), adSpendOn: () => 20 });
    expect(r.weeks[0]).toMatchObject({ from: '2026-03-14', to: '2026-03-14', net: 90 });
    expect(r.weeks[1]).toMatchObject({ from: '2026-03-15', to: '2026-03-21' });
    expect(incoming(r, 'cod')).toEqual([100, 600, 700, 700]);
    expect(outgoing(r, 'adSpend')).toEqual([0, 140, 140, 140]);
    expect(closings(r)).toEqual([1090, 1490, 1980, 2470]);
  });

  it('3. today a Sunday: the first week is a full one', () => {
    // Today 15 March, week 15-21. Orders 8 to 14 March are paid 15 to 21: 700. The next week misses today's order: 23-28 = 600.
    // Ads 16-21 = 6 x 20 = 120. Fixed costs are booked per day, today included: 7 x 10 = 70.
    // Net: 700-120-70-70 = 440; 600-140-60-70 = 330; 700-140-70-70 = 420.
    const r = run({ today: '2026-03-15', orders: daily('2026-03-15'), adSpendOn: () => 20, fixedCostsOn: () => 10 });
    expect(r.weeks[0]).toMatchObject({ from: '2026-03-15', to: '2026-03-21' });
    expect(incoming(r, 'cod')).toEqual([700, 600, 700, 700]);
    expect(outgoing(r, 'adSpend')).toEqual([120, 140, 140, 140]);
    expect(outgoing(r, 'fixedCosts')).toEqual([70, 70, 70, 70]);
    expect(closings(r)).toEqual([1440, 1770, 2190, 2610]);
  });

  it('4. cash on delivery after 10 days and card after 2, crossing weeks', () => {
    // Card, 50 a day: orders of 8 and 9 March are paid on the 10th and 11th; from the 11th on paid from the 13th.
    // Week 10-14: 10, 11, 13, 14 = 4 x 50 = 200. Then 7 x 50 = 350.
    // COD, 100 a day: orders 28 Feb to 9 March are paid 10 to 19 March; from the 11th on paid from the 21st.
    // Week 10-14: 500. Week 15-21: 15-19 and 21 = 6 x 100. Then 700.
    const r = run({ delays: { cod: 10, card: 2 }, orders: [...daily(TUESDAY, { costs: 0 }), ...daily(TUESDAY, { method: 'CARD', receipt: 50, costs: 0 })] });
    expect(incoming(r, 'card')).toEqual([200, 350, 350, 350]);
    expect(incoming(r, 'cod')).toEqual([500, 600, 700, 700]);
    expect(incoming(r, 'total')).toEqual([700, 950, 1050, 1050]);
  });

  it('5. a courier that brings back 20%, with cash owed on delivered orders and on orders still on the way', () => {
    // 3 days to deliver, 7 to pay out, 80% collected. Orders up to 6 March are delivered (3 days later), 7 to 9 are on the way.
    // Delivered 28 Feb to 6 March: paid 10 to 16 March, in full: the cash is already collected.
    // On the way 7, 8, 9: delivered 10, 11, 12, paid 17, 18, 19 at 80 each. Pace from 11 March: paid from 21 March at 80.
    // Week 10-14: 5 x 100. Week 15-21: 2 x 100 + 3 x 80 + 1 x 80 = 520. Then 7 x 80 = 560.
    // Costs are paid for every parcel, returned or not: 5, 6, 7, 7 orders x 10.
    const orders = daily(TUESDAY, (date) => ({ delivery: date <= '2026-03-06' ? { state: 'DELIVERED', date: addDateDays(date, 3) } : { state: 'ON_THE_WAY' } }));
    const r = run({ orders, collection: { rate: 0.8, transitDays: 3 } });
    expect(incoming(r, 'cod')).toEqual([500, 520, 560, 560]);
    expect(outgoing(r, 'shippingAndFees')).toEqual([50, 60, 70, 70]);
    expect(closings(r)).toEqual([1450, 1910, 2400, 2890]);
  });

  it('6. a parcel that came back brings no cash but still costs; one that is late is expected from today', () => {
    // Two old orders, outside the pace: no future orders. 7 days to pay out, 80% collected, 3 days to deliver.
    // A (1 Feb, 500, costs 35) came back on 5 March: 0 in, 35 out on 12 March.
    // B (5 Feb, 200, costs 10) is still on the way, later than usual: today + 7 = 17 March, 200 x 80% = 160 in, 10 out.
    const orders = [order('2026-02-01', { receipt: 500, costs: 35, delivery: { state: 'NOT_COLLECTED', date: '2026-03-05' } }), order('2026-02-05', { receipt: 200, delivery: { state: 'ON_THE_WAY' } })];
    const r = run({ orders, collection: { rate: 0.8, transitDays: 3 } });
    expect(incoming(r, 'cod')).toEqual([0, 160, 0, 0]);
    expect(outgoing(r, 'shippingAndFees')).toEqual([35, 10, 0, 0]);
    expect(closings(r)).toEqual([965, 1115, 1115, 1115]);
  });

  it('7. refunds follow the days they are paid back on, and a refund already made is not paid out again', () => {
    // 70 paid back on each of the four Mondays of the history: 280 / 28 = 10 a day on average, all of it on Mondays: 70 a Monday.
    // Week 10-14 has no Monday left. The next weeks have one each (16, 23, 30 March).
    // A card order of 9 March for 200, 50 already refunded, is paid out on 11 March: 150.
    // It is also the only card order of the history, a Monday: 200 on one Monday in four = 50 each coming Monday, before refunds,
    // paid on the Wednesdays 18 and 25 March and 1 April.
    const monday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() === 1;
    const r = run({ refundsOn: (date) => (monday(date) ? 70 : 0), orders: [order('2026-03-09', { method: 'CARD', receipt: 200, refunded: 50, costs: 0 })] });
    expect(outgoing(r, 'refunds')).toEqual([0, 70, 70, 70]);
    expect(incoming(r, 'card')).toEqual([150, 50, 50, 50]);
    expect(closings(r)).toEqual([1150, 1130, 1110, 1090]);
  });

  it('8. fees leave with the payout, once: for the order already placed and for each one to come', () => {
    // One card order yesterday, Monday 9 March: 1,000 with costs of 40, paid 5 days later, 14 March (week 1).
    // Pace: a quarter of it each Monday: 250 and 10, paid on the Saturdays 21 and 28 March and 4 April.
    const r = run({ delays: { cod: null, card: 5 }, orders: [order('2026-03-09', { method: 'CARD', receipt: 1000, costs: 40 })] });
    expect(incoming(r, 'card')).toEqual([1000, 250, 250, 250]);
    expect(outgoing(r, 'shippingAndFees')).toEqual([40, 10, 10, 10]);
    expect(closings(r)).toEqual([1960, 2200, 2440, 2680]);
    // No cash on delivery order, so its missing delay is neither asked for nor in the way.
    expect(incoming(r, 'cod')).toEqual([0, 0, 0, 0]);
    expect(r.gaps.codDelay).toBe(false);
  });

  it('9. fixed costs over a change of month, and a one-off on its day', () => {
    // Rent 310 in March = 10 a day, 600 in April = 20 a day. Today Tuesday 24 March.
    // Week 24-28: 5 x 10 = 50. Week 29 March-4 April: 3 x 10 + 4 x 20 = 110. Then 7 x 20 = 140.
    // A one-off of 500 on 6 April falls in the week 5-11 April.
    const charge = (when: string, amount: number) => ({ kind: 'FIXED' as const, id: 'rent', name: 'Rent', category: 'RENT', when, amount });
    const { days } = spreadCharges([charge('2026-03', 310), charge('2026-04', 600), { kind: 'ONE_OFF', id: 'x', name: 'Shoot', category: 'OTHER', when: '2026-04-06', amount: 500 }], '2026-03-24', '2026-04-18', 'EGP');
    const on = new Map(days.map((d) => [d.date, d]));
    const r = run({ today: '2026-03-24', fixedCostsOn: (date) => on.get(date)!.fixed, oneOffsOn: (date) => on.get(date)!.oneOff });
    expect(outgoing(r, 'fixedCosts')).toEqual([50, 110, 140, 140]);
    expect(outgoing(r, 'oneOffs')).toEqual([0, 0, 500, 0]);
    expect(closings(r)).toEqual([950, 840, 200, 60]);
  });

  it('10. supplier payments: overdue counts now, undated and later than the last week are left out and counted', async () => {
    // Four weeks from 10 March end on 4 April. 300 due 1 March is late: week 1. 400 due 20 March: week 2. 250 due 4 April: week 4.
    // 900 due 5 April is one day too late. One payment has no date. A paid one and a cancelled purchase never count.
    const payment = (dueDate: string | null, amount: number, paidDate: string | null = null) => ({ id: `${dueDate}`, label: 'BALANCE' as const, dueDate, amount, paidDate, fromTerms: false, dueRule: null, dueOffsetDays: null, depositPercent: null });
    const purchase = (status: 'ORDERED' | 'CANCELLED', payments: ReturnType<typeof payment>[]) => ({ id: 'p1', supplierName: 'Nile', status, currencyCode: 'EGP', paymentsDeclined: false, lines: [], payments });
    const stock = await purchaseCash([purchase('ORDERED', [payment('2026-03-01', 300), payment('2026-03-20', 400), payment('2026-04-04', 250), payment('2026-04-05', 900), payment(null, 77), payment('2026-03-12', 55, '2026-03-09')]), purchase('CANCELLED', [payment('2026-03-12', 999)])], TUESDAY, 'EGP', async () => null);
    expect(stock.undated).toBe(1);
    const r = run({ stock: stock.payments });
    expect(outgoing(r, 'stock')).toEqual([300, 400, 0, 250]);
    expect(r.weeks[0]!.stockPayments).toEqual([{ purchaseId: 'p1', supplierName: 'Nile', label: 'BALANCE', dueDate: '2026-03-01', amount: 300, suggested: false }]);
    expect(r.beyond).toEqual({ count: 1, amount: 900 });
    expect(closings(r)).toEqual([700, 300, 300, 50]);
  });

  it('11. a purchase in dollars is converted: a late payment at its own day’s rate, a coming one at today’s', async () => {
    // Rate 48 on 1 March, 50 today. USD 10 due 1 March = 480, now. USD 20 due 25 March = 1,000 in week 22-28.
    const payment = (dueDate: string, amount: number) => ({ id: dueDate, label: 'OTHER' as const, dueDate, amount, paidDate: null, fromTerms: false, dueRule: null, dueOffsetDays: null, depositPercent: null });
    const purchases = [{ id: 'p1', supplierName: null, status: 'RECEIVED' as const, currencyCode: 'USD', paymentsDeclined: false, lines: [], payments: [payment('2026-03-01', 10), payment('2026-03-25', 20)] }];
    const stock = await purchaseCash(purchases, TUESDAY, 'EGP', async (amount, _from, _to, date) => amount * ({ '2026-03-01': 48, '2026-03-10': 50 }[date] ?? NaN));
    expect(closings(run({ stock: stock.payments }))).toEqual([520, 520, -480, -480]);
    // Without a rate that week is unknown, and so is every balance after it. It is never 0.
    const unknown = run({ stock: (await purchaseCash([{ ...purchases[0]!, payments: [payment('2026-03-25', 20)] }], TUESDAY, 'EGP', async () => null)).payments });
    expect(outgoing(unknown, 'stock')).toEqual([0, 0, null, 0]);
    expect(closings(unknown)).toEqual([1000, 1000, null, null]);
    expect(unknown.notConverted).toHaveLength(1);
  });

  it('12. suggested orders are paid on the supplier’s terms, each on its own order date', () => {
    // Nile, 30% deposit, the rest 7 days after arrival, 14 days to arrive:
    //   Order of 12 March, 300 x 10 = 3,000: 900 on 12 March (week 1), 2,100 on 26 March + 7 = 2 April (week 4).
    //   Order of 20 March, 200 x 10 = 2,000: 600 on 20 March (week 2), 1,400 on 3 April + 7 = 10 April, after the last day (4 April).
    // Delta should have been ordered on 1 March: ordered today, all of its 80 x 10 = 800 due now.
    // 6,000 - 1,700 = 4,300; - 600 = 3,700; 3,700; - 2,100 = 1,600.
    const plan = {
      suppliers: [
        supplier('Nile', { depositPercent: 30, balanceDue: 'DAYS_AFTER_ARRIVAL', balanceDays: 7 }, [item('2026-03-12', '2026-03-26', 300, 10), item('2026-03-20', '2026-04-03', 200, 10), item('2026-03-02', '2026-03-16', 0, 10)]),
        supplier('Delta', { depositPercent: 100, balanceDue: 'ON_ORDER', balanceDays: null }, [item('2026-03-01', '2026-03-08', 80, 10)]),
        // Not a full cost, or no terms: counted, never paid at the known part.
        supplier('Sinai', null, [item('2026-03-12', '2026-03-26', 3, null), item('2026-03-12', '2026-03-26', 6, 10)]),
      ],
    };
    const stock = suggestedCash(plan, TUESDAY);
    expect(stock).toMatchObject({ suggestedWithoutTerms: 1, suggestedWithoutCost: 1, undated: 0 });
    const r = run({ opening: 6000, stock: stock.payments });
    expect(outgoing(r, 'stock')).toEqual([1700, 600, 0, 2100]);
    expect(r.weeks[0]!.stockPayments.map((p) => [p.supplierName, p.label, p.dueDate, p.amount, p.suggested, p.purchaseId])).toEqual([['Delta', 'DEPOSIT', '2026-03-10', 800, true, null], ['Nile', 'DEPOSIT', '2026-03-12', 900, true, null]]);
    expect(r.beyond).toEqual({ count: 1, amount: 1400 });
    expect(closings(r)).toEqual([4300, 3700, 3700, 1600]);
  });

  it('13. half the ads: spend is halved and nothing else moves', () => {
    // Example 1 with ads at 10 a day: 4 x 10 = 40, then 70 a week. Closings rise by 40, 110, 180, 250.
    const r = run({ orders: daily(TUESDAY), adSpendOn: () => 20, adSpendChangePercent: -50 });
    expect(outgoing(r, 'adSpend')).toEqual([40, 70, 70, 70]);
    expect(incoming(r, 'cod')).toEqual([500, 600, 700, 700]);
    expect(closings(r)).toEqual([1410, 1880, 2440, 3000]);
    // Unknown ad spend stays unknown when halved, but stopping every ad costs 0 whatever it was.
    expect(outgoing(run({ adSpendOn: () => null, adSpendChangePercent: -50 }), 'adSpend')).toEqual([null, null, null, null]);
    expect(outgoing(run({ adSpendOn: () => null, adSpendChangePercent: -100 }), 'adSpend')).toEqual([0, 0, 0, 0]);
  });

  it('14. one unknown fee: its week, that net and every later balance are null, and the weeks before stay known', () => {
    // An old order outside the pace, delivered 9 March, paid 16 March (week 2) with unknown costs.
    const r = run({ collection: { rate: 0.8, transitDays: 3 }, orders: [order('2026-02-01', { costs: null, delivery: { state: 'DELIVERED', date: '2026-03-09' } })], oneOffsOn: (date) => (date === '2026-03-11' ? 100 : 0) });
    expect(outgoing(r, 'shippingAndFees')).toEqual([0, null, 0, 0]);
    expect(incoming(r, 'total')).toEqual([0, 100, 0, 0]);
    expect(outgoing(r, 'total')).toEqual([100, null, 0, 0]);
    expect(r.weeks.map((w) => w.net)).toEqual([-100, null, 0, 0]);
    expect(r.weeks.map((w) => w.opening)).toEqual([1000, 900, null, null]);
    expect(closings(r)).toEqual([900, null, null, null]);
    expect(r).toMatchObject({ lowest: null, verdict: { state: 'UNKNOWN', week: null, shortBy: null }, gaps: { ordersWithoutCosts: { OTHER: 1 } } });
  });

  it('15. below zero: the first week it happens, and what is missing at the lowest week', () => {
    // 1,000 - 1,500 on 18 March = -500, then 200 more on 24 March = -700, the lowest. First week: 15 March. Missing: 700.
    const r = run({ stock: [pay('2026-03-18', 1500), pay('2026-03-24', 200)], lowCashLevel: 400 });
    expect(closings(r)).toEqual([1000, -500, -700, -700]);
    expect(r.lowest).toEqual({ week: '2026-03-22', closing: -700 });
    expect(r.verdict).toEqual({ state: 'BELOW_ZERO', week: '2026-03-15', shortBy: 700 });
  });

  it('16. below the merchant’s own level: measured to that level', () => {
    // 1,000 - 300 = 700, against a level of 800: 100 short, first on the week of 15 March. Exactly at the level is not below it.
    const input = { stock: [pay('2026-03-18', 300)] };
    expect(run({ ...input, lowCashLevel: 800 }).verdict).toEqual({ state: 'BELOW_LEVEL', week: '2026-03-15', shortBy: 100 });
    expect(run({ ...input, lowCashLevel: 700 })).toMatchObject({ lowest: { week: '2026-03-15', closing: 700 }, verdict: { state: 'OK', week: null, shortBy: null } });
    expect(run({ ...input, opening: null })).toMatchObject({ lowest: null, verdict: { state: 'UNKNOWN' } });
  });

  it('17. an older balance is moved by supplier payments made since, and by nothing else', async () => {
    // 5,000 on 5 March. Paid since: 1,200 on the 8th and USD 10 at 50 on the 10th = 500. The one paid on the 5th is in the balance.
    const paid = [{ amount: 1200, currencyCode: 'EGP', paidDate: '2026-03-08' }, { amount: 10, currencyCode: 'USD', paidDate: '2026-03-10' }, { amount: 300, currencyCode: 'EGP', paidDate: '2026-03-05' }];
    const moved = await balanceToday({ amount: 5000, asOfDate: '2026-03-05' }, paid, TUESDAY, 'EGP', async (amount) => amount * 50);
    expect(moved).toEqual({ amount: 3300, paidSince: 1700, payments: 2 });
    expect((await balanceToday({ amount: 5000, asOfDate: '2026-03-05' }, paid, TUESDAY, 'EGP', async () => null)).amount).toBeNull();
  });

  it('18. everything together', () => {
    // Tuesday 10 March, opening 2,000, courier 75% collected, 2 days to deliver, COD paid after 3, card after 1. Cents on purpose.
    // COD 80.40 a day, costs 12.10, all delivered 2 days after the order; 9 March is on the way. Card 40.25 a day, costs 3.05.
    // COD owed: ordered 5, 6, 7, 8 (delivered 7 to 10) -> paid 10, 11, 12, 13 in full = 321.60; 9 March: delivered 11, paid 14 at 75% = 60.30.
    //   Pace: ordered from 11 March -> paid from 16 March at 60.30. Week 1: 381.90. Week 2: 16-21 = 6 x 60.30 = 361.80. Then 422.10.
    // Card owed: 9 March -> paid 10. Pace: ordered 11, 12, 13 -> paid 12, 13, 14. Week 1: 4 x 40.25 = 161.00. Then 281.75.
    // Costs. Week 1: 5 x 12.10 + 4 x 3.05 = 72.70. Week 2: 6 x 12.10 + 7 x 3.05 = 93.95. Then 7 x 15.15 = 106.05.
    // Ads 30 a day +10% = 33: 132, then 231. Refunds 5 a day: 20, then 35. Fixed 11 a day from today: 55, then 77. Stock 600 on 17 March.
    // Net 1: 542.90 - (132 + 72.70 + 20 + 55) = 263.20 -> 2,263.20.
    // Net 2: 643.55 - (231 + 600 + 93.95 + 35 + 77) = -393.40 -> 1,869.80.
    // Net 3: 703.85 - (231 + 106.05 + 35 + 77) = 254.80 -> 2,124.60, and the same again -> 2,379.40.
    const orders = [...daily(TUESDAY, (date) => ({ receipt: 80.4, costs: 12.1, delivery: date === '2026-03-09' ? { state: 'ON_THE_WAY' } : { state: 'DELIVERED', date: addDateDays(date, 2) } })), ...daily(TUESDAY, { method: 'CARD', receipt: 40.25, costs: 3.05 })];
    const r = run({ opening: 2000, orders, collection: { rate: 0.75, transitDays: 2 }, delays: { cod: 3, card: 1 }, adSpendOn: () => 30, adSpendChangePercent: 10, refundsOn: () => 5, fixedCostsOn: () => 11, stock: [pay('2026-03-17', 600)] });
    expect(incoming(r, 'cod')).toEqual([381.9, 361.8, 422.1, 422.1]);
    expect(incoming(r, 'card')).toEqual([161, 281.75, 281.75, 281.75]);
    expect(outgoing(r, 'shippingAndFees')).toEqual([72.7, 93.95, 106.05, 106.05]);
    expect(outgoing(r, 'total')).toEqual([279.7, 1036.95, 449.05, 449.05]);
    expect(closings(r)).toEqual([2263.2, 1869.8, 2124.6, 2379.4]);
    expect(r.lowest).toEqual({ week: '2026-03-15', closing: 1869.8 });
  });

  it('19. a suggested order with its order date in week 4: the units of that date, deposit and balance in their own weeks', () => {
    // From the real buying plan. 10 a day, 14 days to arrive, 7 days of buffer, 30 days of cover, 430 available.
    // Reorder point 10 x 21 = 210. (430 - 210) / 10 = 22 days: order on 10 March + 22 = 1 April, a Wednesday in week 4 (29 March - 4 April).
    // Units on that day: 10 x (22 + 14 + 7 + 30) = 730, less 430 = 300. (Today it would be 510 - 430 = 80, which is 1,600: wrong here.)
    // 300 x 20 = 6,000. Deposit 30% = 1,800 on 1 April. Arrives 15 April, balance 10 days later: 4,200 on 25 April,
    // the Saturday that ends week 7 (19 - 25 April).
    const terms = { supplierName: 'Nile', depositPercent: 30, balanceDue: 'DAYS_AFTER_ARRIVAL' as const, balanceDays: 10 };
    const forecast = forecastFor({
      today: TUESDAY, tracked: true,
      stock: { state: 'KNOWN', reason: null, counted: { onHand: 430, available: 430, committed: 0, incoming: 0 } } as never,
      velocity: { days: 28, unitsPerDay: 10, unitsCounted: 280, daysCounted: 28, daysOutOfStock: 0, daysUnknown: 0, state: 'KNOWN', reason: null } as never,
      weeklyRates: [10, 10, 10, 10],
      planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true },
      onOrder: { ordered: 0, planned: 0, expectedArrivalDate: null },
      addDays: addDateDays,
    });
    const plan = buildBuyingPlan({
      currency: 'EGP', today: TUESDAY, coverDays: 30, unitCosts: new Map([['v1', 20]]), terms: new Map([['nile', terms]]), purchases: [], due: { amount: 0, reason: null }, truncated: null,
      variants: [{ variantId: 'v1', product: { id: 'p1', title: 'Shirt' }, variant: { title: null, sku: null }, supplier: 'Nile', forecast }],
    });
    expect(plan.suppliers[0]!.items[0]).toMatchObject({ orderBy: '2026-04-01', arrivesBy: '2026-04-15', suggestedUnits: 300 });
    const r = run({ weeks: 8, opening: 10000, stock: suggestedCash(plan, TUESDAY).payments });
    expect(outgoing(r, 'stock')).toEqual([0, 0, 0, 1800, 0, 0, 4200, 0]);
    expect(r.weeks[3]!.stockPayments).toEqual([{ purchaseId: null, supplierName: 'Nile', label: 'DEPOSIT', dueDate: '2026-04-01', amount: 1800, suggested: true }]);
    expect(r.weeks[6]!.stockPayments).toEqual([{ purchaseId: null, supplierName: 'Nile', label: 'BALANCE', dueDate: '2026-04-25', amount: 4200, suggested: true }]);
    expect(closings(r)).toEqual([10000, 10000, 10000, 8200, 8200, 8200, 4000, 4000]);
  });

  it('20. products of one supplier with one order date are one order; one without a cost only leaves out its own order', () => {
    // 12 March: 100 x 5 + 50 x 4 = 700. Half now: 350 on 12 March (week 1). The rest when the slower product is in, 2 April: 350 (week 4).
    // 18 March: a product without a cost. That order is left out and counted, and the one of 12 March stays.
    const stock = suggestedCash({ suppliers: [supplier('Nile', { depositPercent: 50, balanceDue: 'ON_ARRIVAL', balanceDays: null }, [item('2026-03-12', '2026-03-26', 100, 5), item('2026-03-12', '2026-04-02', 50, 4), item('2026-03-18', '2026-04-01', 9, null)])] }, TUESDAY);
    expect(stock).toMatchObject({ suggestedWithoutCost: 1, suggestedWithoutTerms: 0 });
    expect(outgoing(run({ stock: stock.payments }), 'stock')).toEqual([350, 0, 0, 350]);
  });

  it('21. a deposit paid on a purchase that was cancelled later left the bank; the rest of it is never paid', async () => {
    // 10,000 on Monday 9 March. 3,000 paid on Tuesday 10 March. Cancelled on Wednesday 11 March, which is today.
    // 10,000 - 3,000 = 7,000 today. The 7,000 that was due on 20 March is not owed any more, so the balance stays 7,000.
    const today = '2026-03-11';
    const part = { fromTerms: true, dueRule: null, dueOffsetDays: null, depositPercent: null };
    const cancelled = { id: 'p1', supplierName: 'Nile', status: 'CANCELLED' as const, currencyCode: 'EGP', paymentsDeclined: false, lines: [], payments: [{ ...part, id: 'a', label: 'DEPOSIT' as const, dueDate: '2026-03-10', amount: 3000, paidDate: '2026-03-10' }, { ...part, id: 'b', label: 'BALANCE' as const, dueDate: '2026-03-20', amount: 7000, paidDate: null }] };
    const moved = await balanceToday({ amount: 10000, asOfDate: '2026-03-09' }, [{ amount: 3000, currencyCode: 'EGP', paidDate: '2026-03-10' }], today, 'EGP', async () => null);
    expect(moved).toEqual({ amount: 7000, paidSince: 3000, payments: 1 });
    const stock = await purchaseCash([cancelled], today, 'EGP', async () => null);
    expect(stock).toMatchObject({ payments: [], undated: 0, withoutPayments: 0 });
    expect(closings(run({ today, opening: moved.amount, stock: stock.payments }))).toEqual([7000, 7000, 7000, 7000]);
  });

  it('22. a known short week is said although a later week is unknown: below zero', () => {
    // 1,000 - 1,600 on 12 March = -600. 100 more on 18 March = -700. The payment of 24 March has no exchange rate.
    // First short week: 10 March. Lowest known: -700 in the week of 15 March, so 700 is missing.
    const r = run({ stock: [pay('2026-03-12', 1600), pay('2026-03-18', 100), pay('2026-03-24', null)], lowCashLevel: 400 });
    expect(closings(r)).toEqual([-600, -700, null, null]);
    expect(r.lowest).toEqual({ week: '2026-03-15', closing: -700 });
    expect(r.verdict).toEqual({ state: 'BELOW_ZERO', week: '2026-03-10', shortBy: 700 });
  });

  it('23. a known short week is said although a later week is unknown: below the level', () => {
    // 1,000 - 300 = 700, then - 50 = 650, against a level of 800: 150 missing at the lowest known week.
    const r = run({ stock: [pay('2026-03-12', 300), pay('2026-03-18', 50), pay('2026-03-24', null)], lowCashLevel: 800 });
    expect(closings(r)).toEqual([700, 650, null, null]);
    expect(r.lowest).toEqual({ week: '2026-03-15', closing: 650 });
    expect(r.verdict).toEqual({ state: 'BELOW_LEVEL', week: '2026-03-10', shortBy: 150 });
  });

  it('24. an unknown week before the one that would be short: unknown, because no balance after it is known', () => {
    // 1,000 in week 1, unknown on 17 March, then 5,000 on 24 March. How short that is depends on what week 2 costs.
    const input = { stock: [pay('2026-03-17', null), pay('2026-03-24', 5000)] };
    const r = run({ ...input, lowCashLevel: 800 });
    expect(closings(r)).toEqual([1000, null, null, null]);
    expect(r).toMatchObject({ lowest: null, verdict: { state: 'UNKNOWN', week: null, shortBy: null } });
    // With a level of 1,200 the first week is already 200 short, and that is known.
    expect(run({ ...input, lowCashLevel: 1200 })).toMatchObject({ lowest: { week: '2026-03-10', closing: 1000 }, verdict: { state: 'BELOW_LEVEL', week: '2026-03-10', shortBy: 200 } });
  });

  it('25. a received purchase without known payments is counted as unknown, not as paid', async () => {
    // 10 x 50 = 500 received and nothing said about paying it. With an empty list sent, or at no cost, there is nothing to ask.
    const received = { id: 'p1', supplierName: 'Nile', status: 'RECEIVED' as const, currencyCode: 'EGP', paymentsDeclined: false, lines: [{ variantId: null, title: 'Shirt', units: 10, unitCost: 50 as number | null }], payments: [] };
    const cash = async (over: Partial<typeof received>) => (await purchaseCash([{ ...received, ...over }], TUESDAY, 'EGP', async () => null)).withoutPayments;
    expect(await cash({})).toBe(1);
    expect(await cash({ lines: [{ ...received.lines[0]!, unitCost: null }] })).toBe(1);
    expect(await cash({ paymentsDeclined: true })).toBe(0);
    expect(await cash({ lines: [{ ...received.lines[0]!, unitCost: 0 }] })).toBe(0);
  });

  it('26. what the merchant left out of a purchase’s total is not paid', async () => {
    // Total 1,000, 30% deposit on 12 March, the rest on arrival, 25 March. The merchant left out 200: 300 + (1,000 - 300 - 200) = 800.
    const dates = { orderDate: '2026-03-12', expectedArrivalDate: '2026-03-25', receivedDate: null };
    const terms = { depositPercent: 30, balanceDue: 'ON_ARRIVAL' as const, balanceDays: null };
    const payments = followPurchase(paymentsFromTerms(terms, 1000, dates), 1000, dates, { leftOut: 200, balanceRule: balanceRuleOf(terms) }).map((p, i) => ({ ...p, id: `${i}` }));
    const stock = await purchaseCash([{ id: 'p1', supplierName: 'Nile', status: 'PLANNED', currencyCode: 'EGP', paymentsDeclined: false, lines: [{ variantId: null, title: 'Shirt', units: 10, unitCost: 100 }], payments }], TUESDAY, 'EGP', async () => null);
    expect(outgoing(run({ stock: stock.payments }), 'stock')).toEqual([300, 0, 500, 0]);
  });

  it('27. a first order after the 30 cover days is still in the forecast', () => {
    // 18 March, 900 in stock, 10 a day, 14 days of lead time and 7 of buffer: (900 - 210) / 10 = 69 days, so 26 May.
    // For that day: 10 x (69 + 14 + 7 + 30) - 900 = 300 units x 20 = 6,000, half now and half on arrival on 9 June.
    const today = '2026-03-18';
    const planFor = (listDays?: number) => buildBuyingPlan({
      currency: 'EGP', today, coverDays: 30, listDays, unitCosts: new Map([['v1', 20]]), purchases: [], due: { amount: 0, reason: null }, truncated: null,
      terms: new Map([['nile', { supplierName: 'Nile', depositPercent: 50, balanceDue: 'ON_ARRIVAL' as const, balanceDays: null }]]),
      variants: [{ variantId: 'v1', product: { id: 'p1', title: 'Shirt' }, variant: { title: null, sku: null }, supplier: 'Nile', forecast: forecastFor({
        today, tracked: true,
        stock: { state: 'KNOWN', reason: null, counted: { onHand: 900, available: 900, committed: 0, incoming: 0 } } as never,
        velocity: { days: 28, unitsPerDay: 10, unitsCounted: 280, daysCounted: 28, daysOutOfStock: 0, daysUnknown: 0, state: 'KNOWN', reason: null } as never,
        weeklyRates: [10, 10, 10, 10], planning: { leadTimeDays: 14, safetyBufferDays: 7, merchantConfirmed: true }, onOrder: { ordered: 0, planned: 0, expectedArrivalDate: null }, addDays: addDateDays,
      }) }],
    });
    // 13 weeks end on 13 June, 87 days ahead. The buying plan screen itself stops at its 30 days, and so does a forecast that ends before 26 May.
    expect(planFor(87).suppliers[0]!.items[0]).toMatchObject({ orderBy: '2026-05-26', arrivesBy: '2026-06-09', suggestedUnits: 300, lineCost: 6000 });
    expect(planFor().suppliers).toEqual([]);
    expect(planFor(68).suppliers).toEqual([]);
    expect(planFor(69).suppliers).toHaveLength(1);
    const stock = outgoing(run({ today, weeks: 13, opening: 10000, stock: suggestedCash(planFor(87), today).payments }), 'stock');
    expect(stock).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3000, 0, 3000]);
  });

  it('28. cash on delivery that was collected, then sent back by the customer', () => {
    // 300 delivered on 16 March, paid out on 23 March. The 300 refund of 18 March is already out of the bank.
    const today = '2026-03-18';
    const r = run({ today, collection: { rate: 0.8, transitDays: 2 }, orders: [order('2026-03-14', { receipt: 300, refunded: 300, costs: 0, delivery: { state: 'DELIVERED', date: '2026-03-16' } })] });
    // The pace is one order of 300 in 28 days: it is paid from 24 March on, at 80%. 300 / 28 x 0.8 = 8.571 a day, shaped by weekday.
    const without = run({ today, collection: { rate: 0.8, transitDays: 2 }, orders: [order('2026-03-14', { receipt: 300, refunded: 300, costs: 0, delivery: { state: 'NOT_COLLECTED', date: '2026-03-16' } })] });
    expect(incoming(r, 'cod').map((v, i) => Math.round(v! - incoming(without, 'cod')[i]!))).toEqual([0, 300, 0, 0]);
  });

  it('29. days the ad accounts were not read for are not days without spend', () => {
    // 20 a day. Read up to 7 March: 8 and 9 March are missing, and the pace stays 20 a day (140 a week), not 26 x 20 / 28.
    const spend = (through: string) => ({ adSpendOn: (date: string) => (date <= through ? 20 : 0), adSpendThrough: through });
    expect(outgoing(run(spend('2026-03-07')), 'adSpend')).toEqual([80, 140, 140, 140]);
    // 3 full days missing is the most: with 4 (read up to 5 March) nobody knows whether the ads still run.
    expect(outgoing(run(spend('2026-03-06')), 'adSpend')).toEqual([80, 140, 140, 140]);
    const old = run(spend('2026-03-05'));
    expect(outgoing(old, 'adSpend')).toEqual([null, null, null, null]);
    expect(old.gaps.adSpend).toBe(true);
    expect(outgoing(run({ adSpendOn: () => 0, adSpendThrough: null }), 'adSpend')).toEqual([null, null, null, null]);
    // With every ad stopped nothing is spent, whatever is not known about before.
    expect(outgoing(run({ ...spend('2026-03-01'), adSpendChangePercent: -100 }), 'adSpend')).toEqual([0, 0, 0, 0]);
  });
});
