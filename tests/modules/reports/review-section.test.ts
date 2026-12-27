import { describe, expect, it } from 'vitest';

import { periodBefore } from '../../../src/modules/reports/review-producer.js';
import { reviewActions, reviewGoals, reviewMetrics, reviewProducts, reviewProfit } from '../../../src/modules/reports/review-section.js';

describe('review section', () => {
  it('keeps an unknown figure null, never 0, and keeps the comparison', () => {
    const rows = reviewMetrics({
      revenue: { value: 1200.456, previous: 1000, change: 20.04, state: 'KNOWN', goodWhen: 'UP' },
      adSpend: { value: 0, previous: null, change: null, state: 'UNKNOWN', goodWhen: 'DOWN' },
    });
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey.revenue).toMatchObject({ value: 1200.46, previous: 1000, changePct: 20, goodWhen: 'UP' });
    expect(byKey.adSpend).toMatchObject({ value: null, changePct: null });
    expect(byKey.orders).toMatchObject({ value: null, state: 'UNKNOWN' });
  });

  it('lists the best five and the products that need a decision, most serious first by list order', () => {
    const item = (title: string, advice: string | null, contribution = 10) => ({ product: { title }, advice, current: { soldUnits: 3, netProductRevenue: 90, marginPct: 30, contributionBeforeAds: contribution }, stock: { daysOfCover: 4.4 }, change: { netProductRevenue: 5 } });
    const view = reviewProducts([item('A', null), item('B', 'RESTOCK'), item('C', 'RESTOCK_SOON'), item('D', null, -5), item('E', 'CHECK_RETURNS'), item('F', 'REVIEW_STALLED')]);
    expect(view.top.map((p) => p.title)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(view.watch.map((w) => w.issue)).toEqual(['OUT_OF_STOCK', 'LOW_STOCK', 'LOSING_MONEY', 'HIGH_RETURNS', 'STALLED']);
    expect(view.watch[1]!.detail).toContain('4 days');
  });

  it('compares sales with the monthly target only in a monthly review, and says when no goal is set', () => {
    const base = { targetRoas: 3, monthlyRevenueTarget: 10000, roas: 2, revenue: 2500, days: 7 };
    expect(reviewGoals({ ...base, frequency: 'WEEKLY' })).toMatchObject({ roasMet: false, revenueShareOfMonthlyTargetPct: null });
    expect(reviewGoals({ ...base, frequency: 'MONTHLY', days: 30 })).toMatchObject({ revenueShareOfMonthlyTargetPct: 25 });
    expect(reviewGoals({ ...base, targetRoas: null, monthlyRevenueTarget: null, frequency: 'MONTHLY' })).toMatchObject({ roasMet: null, revenueShareOfMonthlyTargetPct: null });
    expect(reviewGoals({ ...base, roas: null, frequency: 'WEEKLY' }).roasMet).toBeNull();
  });
});

import { reviewDecisions } from '../../../src/modules/reports/review-section.js';

describe('review decisions', () => {
  it('lists what was recorded in the period and the follow-ups that have come due, never archived ones', () => {
    const items = [
      { kind: 'DECISION', title: 'Pause TikTok', occurredOn: '2026-12-15', followUpOn: '2026-12-18', archived: false },
      { kind: 'OUTCOME', title: 'Sales held', occurredOn: '2026-12-16', followUpOn: null, archived: false },
      { kind: 'DECISION', title: 'Old', occurredOn: '2026-11-01', followUpOn: '2027-02-01', archived: false },
      { kind: 'DECISION', title: 'Gone', occurredOn: '2026-12-14', followUpOn: '2026-12-15', archived: true },
      { kind: 'FACT', title: 'Not a decision', occurredOn: '2026-12-14', followUpOn: null, archived: false },
    ];
    const view = reviewDecisions(items, { from: '2026-12-13', to: '2026-12-19' });
    expect(view.recorded.map((d) => d.title)).toEqual(['Pause TikTok', 'Sales held']);
    expect(view.followUpsDue.map((d) => d.title)).toEqual(['Pause TikTok']);
  });
});

import { reviewDrivers } from '../../../src/modules/reports/review-section.js';

describe('review drivers', () => {
  const m = (key: string, changePct: number | null) => ({ key, label: key, value: 1, previous: 1, changePct, goodWhen: 'UP' as const, state: 'KNOWN', unit: 'COUNT' as const });
  it('states only measured differences and stays silent about unknown ones', () => {
    expect(reviewDrivers([m('revenue', 20), m('orders', 10), m('aov', 9.1), m('adSpend', -30), m('blendedRoas', 15), m('refunds', 40)])).toEqual([
      'Sales rose 20%: orders +10%, average order value +9.1%.',
      'Ad spend fell 30%, return on ad spend +15%.',
      'Refunds rose 40%.',
    ]);
    expect(reviewDrivers([m('revenue', null), m('orders', 5), m('refunds', 10)])).toEqual([]);
  });
});

describe('what you kept and what to do next', () => {
  const amount = (value: number | null) => ({ amount: value });
  const statement = (over: Record<string, unknown> = {}, pendingDelivery: unknown = null) => ({
    range: { from: '2026-11-01', to: '2026-11-30' },
    revenueBasis: { pendingDelivery },
    total: {
      revenue: { netRevenue: amount(1000), shippingCharged: amount(0) },
      costs: { cogs: amount(400), shippingCost: amount(100), paymentFees: amount(20), returnLoss: amount(0), otherCosts: amount(0) },
      adSpend: amount(200), fixedCosts: amount(80), oneOffExpenses: amount(0), netProfit: amount(200), ...over,
    },
  });

  it('lists the lines that lead to net profit, leaves out costs that are zero, and gives the share kept', () => {
    const view = reviewProfit(statement(), statement({ netProfit: amount(160) }));
    expect(view.lines.map((l) => l.key)).toEqual(['netRevenue', 'cogs', 'shippingCost', 'paymentFees', 'adSpend', 'fixedCosts']);
    expect(view.lines.slice(1).reduce((left, l) => left - l.value!, view.lines[0]!.value!)).toBe(view.netProfit.value);
    expect(view).toMatchObject({ marginPct: 20, netProfit: { value: 200, previous: 160, changePct: 25 }, comparedWith: { from: '2026-11-01', to: '2026-11-30' }, notes: [] });
  });

  it('keeps an unknown cost on the list and the profit unknown, never 0', () => {
    const view = reviewProfit(statement({ adSpend: amount(null), netProfit: amount(null) }), statement());
    expect(view.lines.find((l) => l.key === 'adSpend')).toMatchObject({ value: null, changePct: null });
    expect(view).toMatchObject({ marginPct: null, netProfit: { value: null, changePct: null } });
  });

  it('says what is still on its way when sales are counted on delivery', () => {
    expect(reviewProfit(statement({}, { orders: 3 }), statement()).notes).toEqual(['Sales are counted when they are delivered. 3 orders are still on the way and not counted yet.']);
    expect(reviewProfit(statement({}, { orders: 0 }), statement()).notes).toEqual(['Sales are counted when they are delivered.']);
  });

  it('compares a whole month with the calendar month before, and a week with the week before', () => {
    expect(periodBefore({ from: '2026-03-01', to: '2026-03-31', days: 31 })).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodBefore({ from: '2026-12-13', to: '2026-12-19', days: 7 })).toEqual({ from: '2026-12-06', to: '2026-12-12' });
  });

  it('gives the advice in its own words, and money only when it is fully known', () => {
    const finding = (state: string, expected: number | null) => ({ finding: { id: 'fnd_1', title: 'Order today', subject: { name: 'Cap' }, suggestion: 'Order 40 units of Cap today.', nextCheck: 'x', why: 'It runs out first.', decision: { moneyAtStake: { state, expected, currency: 'USD', horizonDays: 14 } } } });
    expect(reviewActions([finding('KNOWN', 300), finding('PARTIAL', 300), finding('UNKNOWN', null)]).map((a) => a.atStake)).toEqual([{ amount: 300, currency: 'USD', days: 14 }, null, null]);
    expect(reviewActions([finding('KNOWN', 300)])[0]).toMatchObject({ title: 'Order today', subject: 'Cap', action: 'Order 40 units of Cap today.' });
  });
});
