import { describe, expect, it } from 'vitest';
import { bundleFindingDrafts } from '../../../src/modules/commerce/bundle-findings.js';

/** 400 orders were read: `a` is in `withA` of them, `b` in `withB`, both in `orders`. */
const pair = (a: string, b: string, withA: number, withB: number, orders: number) => ({ a, b, aTitle: `Product ${a}`, bTitle: `Product ${b}`, orders, baskets: 400, confidence: orders / withA, lift: (orders * 400) / (withA * withB) });
const read = (pairs: Array<ReturnType<typeof pair>>, complete = true) => bundleFindingDrafts({ readiness: { complete, reason: null, evaluatedOrders: 400, evaluatedVariants: 10, historyFrom: '2025-12-03', limitations: [] }, window: { from: '2026-02-03', to: '2026-03-02', previousFrom: '2026-01-06', previousTo: '2026-02-02' }, pairs });

describe('products bought together', () => {
  it('offers the second product on the page of the one bought more, with the orders behind it', () => {
    const [draft, ...rest] = read([pair('bulbs', 'lamp', 20, 50, 15)]);
    expect(rest).toEqual([]);
    // 15 × 400 ÷ (20 × 50) = 6 times more often than by chance; 50 - 15 = 35 left without it.
    expect(draft).toMatchObject({
      ruleId: 'product_bought_together', entityId: 'lamp', title: 'Customers buy Product lamp and Product bulbs together',
      summary: '15 of the 50 orders with Product lamp in the last 90 days also had Product bulbs, 6 times more often than by chance. The other 35 left without it.',
      evidence: { pairOrders: 15, ordersWithProduct: 50, ordersWithoutPartner: 35, timesMoreThanChance: 6, partnerProductId: 'bulbs' },
    });
    expect(draft!.suggestedAction).toContain('Offer Product bulbs on the page of Product lamp');
    expect(draft!.decision).toBeUndefined();
    expect(draft!.observationStart.toISOString()).toBe('2025-12-03T00:00:00.000Z');
  });
  it.each([
    ['the order history is not complete', read([pair('a', 'b', 50, 20, 15)], false)],
    ['nearly every buyer already takes both', read([pair('a', 'b', 18, 15, 14)])],
    ['there are no pairs', read([])],
  ])('stays silent when %s', (_name, drafts) => {
    expect(drafts).toEqual([]);
  });
  it('gives one offer per product and at most three, most missed orders first', () => {
    const drafts = read([pair('a', 'x', 60, 20, 12), pair('a', 'y', 60, 20, 15), pair('b', 'x', 90, 20, 12), pair('c', 'x', 40, 20, 12), pair('d', 'x', 30, 20, 12)]);
    expect(drafts.map((d) => [d.entityId, d.evidence!.partnerProductId])).toEqual([['b', 'x'], ['a', 'x'], ['c', 'x']]);
  });
});
