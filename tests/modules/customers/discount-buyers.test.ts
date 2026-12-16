import { describe, expect, it } from 'vitest';
import { buildDiscountSummary, type DiscountOrderFact } from '../../../src/modules/customers/discount-buyers.js';

let n = 0;
const order = (over: Partial<DiscountOrderFact> = {}): DiscountOrderFact => ({
  orderId: `o${++n}`, customerKey: `c${n}`, customerOrderIndex: 1, date: '2026-03-10', netRevenue: 100, contribution: 30, discount: 0, discountCodes: [], ...over,
});
const range = { from: '2026-03-01', to: '2026-03-31' };
const many = (count: number, make: (i: number) => Partial<DiscountOrderFact>) => Array.from({ length: count }, (_, i) => order(make(i)));

describe('Discounts (AHM-309)', () => {
  it('splits orders into discounted and full price that add up to all orders in range', () => {
    const facts = [...many(4, () => ({ discount: 10, discountCodes: ['SAVE10'] })), ...many(6, () => ({})), order({ date: '2026-02-01' })];
    const s = buildDiscountSummary(facts, range);
    expect(s.orders).toEqual({ total: 10, discounted: 4, fullPrice: 6, discountedShare: 0.4 });
    expect(s.orders.discounted + s.orders.fullPrice).toBe(s.orders.total);
    expect(s.discountGiven.amount).toBe(40);
  });

  it('counts an automatic discount (amount, no code) as discounted', () => {
    const s = buildDiscountSummary([order({ discount: 5 }), order()], range);
    expect(s.orders.discounted).toBe(1);
  });

  it('gives margin on discounted and full-price orders, leaving out orders whose cost is unknown', () => {
    const facts = [order({ discount: 20, discountCodes: ['A'], contribution: 10 }), order({ discount: 20, discountCodes: ['A'], contribution: null }), order({ contribution: 40 })];
    const s = buildDiscountSummary(facts, range);
    expect(s.margin.discounted).toEqual({ pct: 10, known: 1, total: 2 });
    expect(s.margin.fullPrice.pct).toBe(40);
  });

  it('is Unknown, not 0, when a discount amount is missing on some orders', () => {
    const s = buildDiscountSummary([order({ discountCodes: ['A'], discount: null }), order({ discountCodes: ['A'], discount: 10 })], range);
    expect(s.discountGiven.amount).toBeNull();
    expect(s.discountGiven.knownAmount).toBe(10);
  });

  it('judges whether first-time buyers came back only with enough buyers, by the Customers definition', () => {
    const buyersWithLater = many(10, (i) => ({ customerKey: `d${i}`, discount: 10, discountCodes: ['WELCOME'] }));
    // Three of them have a later order (index 2) in the data read.
    const later = [0, 1, 2].map((i) => order({ customerKey: `d${i}`, customerOrderIndex: 2, date: '2026-04-05' }));
    const s = buildDiscountSummary([...buyersWithLater, ...later], range);
    expect(s.firstTimeBuyers.withDiscount).toMatchObject({ firstTimeBuyers: 10, cameBack: 3, cameBackRate: 0.3, enoughToJudge: true });
    const few = buildDiscountSummary(buyersWithLater.slice(0, 4), range);
    expect(few.firstTimeBuyers.withDiscount).toMatchObject({ firstTimeBuyers: 4, cameBack: null, cameBackRate: null, enoughToJudge: false });
  });

  it('lists top codes only with enough orders, and not an order with two codes', () => {
    const facts = [...many(6, () => ({ discount: 10, discountCodes: ['BIG'] })), ...many(2, () => ({ discount: 10, discountCodes: ['TINY'] })), ...many(5, () => ({ discount: 10, discountCodes: ['A', 'B'] }))];
    const s = buildDiscountSummary(facts, range);
    expect(s.topCodes.map((c) => c.code)).toEqual(['BIG']);
    expect(s.topCodes[0]).toMatchObject({ orders: 6 });
  });

  it('carries no customer key or order id in the output', () => {
    const json = JSON.stringify(buildDiscountSummary(many(12, (i) => ({ customerKey: `secret-${i}`, discountCodes: ['X'], discount: 5 })), range));
    expect(json).not.toMatch(/secret-|"o\d+"|customerKey|orderId/);
  });
});
