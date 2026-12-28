import { describe, expect, it } from 'vitest';

import { impactView, summariseImpact } from '../../../../src/modules/intelligence/index.js';

type Finding = Parameters<typeof summariseImpact>[0][number];
let n = 0;
const finding = (ruleId: string, amount: number | null, horizonDays: number | null, over: { area?: Finding['area']; subject?: string | null; type?: string; low?: number; high?: number; currency?: string | null } = {}): Finding =>
  ({
    id: `fnd_${n++}`, ruleId, area: over.area ?? 'MONEY', subject: { type: over.type ?? 'PRODUCT', id: over.subject === undefined ? `subject-${n}` : over.subject, name: null }, decision: null,
    impact: { amount, low: over.low ?? amount, high: over.high ?? amount, horizonDays, currency: over.currency === undefined ? 'USD' : over.currency, state: amount === null ? 'UNKNOWN' : 'KNOWN', score: 0.5 },
  }) as Finding;
const reasons = (summary: ReturnType<typeof summariseImpact>) => Object.fromEntries(summary.notCounted.map((r) => [r.reason, r.count]));

describe('what the findings are worth together', () => {
  it('counts a weekly amount for thirty days and a one-time amount once', () => {
    const summary = summariseImpact([finding('product_refunds_high', 70, 7, { area: 'PRODUCTS', low: 35 }), finding('inventory_sold_out', 100, 14, { area: 'PRODUCTS' })], 'USD');
    // 70 × 30 / 7 = 300, and 100 as it is.
    expect(summary).toMatchObject({ days: 30, currency: 'USD', low: 250, expected: 400, high: 400, counted: 2, notCounted: [], byArea: [{ area: 'PRODUCTS', expected: 400, counted: 2 }] });
  });

  it('counts only the part of a one-time amount that falls in the thirty days', () => {
    expect(summariseImpact([finding('inventory_sold_out', 120, 60)], 'USD').expected).toBe(60);
  });

  it('leaves out cash, the gap to a target, and amounts it cannot place, and says how many', () => {
    const summary = summariseImpact([
      finding('product_refunds_high', 7, 7),
      finding('inventory_slow_moving_value', 5000, 90, { subject: null, type: 'STORE' }),
      finding('money_month_behind_target', 6000, 3, { subject: null, type: 'STORE' }),
      finding('money_cost_outgrowing_revenue', 300, 7, { subject: null, type: 'STORE' }),
      finding('ads_account_funds_low', null, null),
      // An amount without its span could be a day's or a year's.
      finding('product_refunds_high', 90, null),
      finding('product_refunds_high', 90, 7, { currency: 'EGP' }),
    ], 'USD');
    expect(summary).toMatchObject({ expected: 30, counted: 1 });
    expect(reasons(summary)).toEqual({ CASH: 1, TARGET_GAP: 2, NO_AMOUNT: 2, OTHER_CURRENCY: 1 });
  });

  it('counts the ads on an empty shelf and the sales that shelf misses once, by the larger side', () => {
    const shelf = [
      finding('inventory_stockout_before_restock', 500, 14, { type: 'VARIANT' }),
      finding('inventory_reorder_now', 200, 21, { type: 'VARIANT' }),
      finding('inventory_ads_on_low_stock', 450, 14),
      finding('stock_ads_run_out_before_restock', 450, 14, { type: 'CAMPAIGN' }),
    ];
    const summary = summariseImpact(shelf, 'USD');
    expect(summary).toMatchObject({ expected: 700, counted: 2 });
    expect(reasons(summary)).toEqual({ SAME_MONEY: 2 });
    expect(summariseImpact(shelf.slice(2), 'USD')).toMatchObject({ expected: 450, counted: 1 });
  });

  it('counts two findings about one campaign once, and two about the whole store as two', () => {
    const one = summariseImpact([finding('ads_below_break_even', 70, 7, { type: 'CAMPAIGN', subject: 'c1' }), finding('ads_spend_without_purchases', 140, 7, { type: 'CAMPAIGN', subject: 'c1' })], 'USD');
    expect(one).toMatchObject({ expected: 600, counted: 1 });
    const store = summariseImpact([finding('money_shipping_loss_rising', 70, 7, { type: 'STORE', subject: null }), finding('storefront_source_sessions_no_purchases', 140, 7, { type: 'STORE', subject: null })], 'USD');
    expect(store).toMatchObject({ expected: 900, counted: 2 });
  });

  it('has no total, and not 0, when nothing has an amount', () => {
    expect(summariseImpact([finding('ads_account_funds_low', null, null)], 'USD')).toMatchObject({ low: null, expected: null, high: null, counted: 0, byArea: [] });
  });

  it('says in words what each amount is', () => {
    expect(impactView(finding('product_refunds_high', 70, 7))).toEqual({ kind: 'EVERY_WEEK', period: 'a week' });
    expect(impactView(finding('inventory_sold_out', 70, 14))).toEqual({ kind: 'ONE_TIME', period: 'once, over the next 14 days' });
    expect(impactView(finding('inventory_slow_moving_value', 70, 90))).toEqual({ kind: 'CASH', period: 'cash, not a loss' });
    expect(impactView(finding('money_margin_below_target', 70, 7))).toEqual({ kind: 'TARGET_GAP', period: 'a week' });
    expect(impactView(finding('money_month_behind_target', 70, 3))).toEqual({ kind: 'TARGET_GAP', period: 'by the end of the month' });
    expect(impactView(finding('ads_account_funds_low', null, null))).toEqual({ kind: null, period: null });
  });
});
