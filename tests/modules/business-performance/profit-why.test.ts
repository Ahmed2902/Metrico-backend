import { describe, expect, it } from 'vitest';
import type { Statement } from '../../../src/modules/business-performance/money-statement.js';
import { profitWhy } from '../../../src/modules/business-performance/profit-why.js';

const line = (amount: number | null) => ({ amount });
const statement = (v: { sales: number; cogs: number | null; ads: number; fixed?: number }) => {
  const net = v.cogs === null ? null : v.sales - v.cogs - v.ads - (v.fixed ?? 0);
  return {
    revenue: { netRevenue: line(v.sales), shippingCharged: line(0) },
    costs: { cogs: line(v.cogs), shippingCost: line(0), paymentFees: line(0), returnLoss: line(0), otherCosts: line(0) },
    adSpend: line(v.ads), fixedCosts: line(v.fixed ?? 0), oneOffExpenses: line(0), netProfit: line(net),
  } as unknown as Statement;
};

describe('why net profit moved', () => {
  it('says the change, then what moved it, then what held it back', () => {
    // 10,000 - 4,000 - 2,000 = 4,000 before; 9,000 - 3,600 - 4,500 = 900 now: 3,100 less.
    expect(profitWhy(statement({ sales: 9000, cogs: 3600, ads: 4500 }), statement({ sales: 10000, cogs: 4000, ads: 2000 }), 'EGP')).toEqual([
      'Net profit fell by 3,100 EGP against the period before.',
      'Ad spend rose by 2,500 EGP.',
      'Net sales fell by 1,000 EGP.',
      'Product cost fell by 400 EGP, which made up for some of it.',
    ]);
  });
  it('reads a rise the same way', () => {
    expect(profitWhy(statement({ sales: 12000, cogs: 4800, ads: 2000 }), statement({ sales: 10000, cogs: 4000, ads: 2000 }), 'EGP')).toEqual([
      'Net profit rose by 1,200 EGP against the period before.',
      'Net sales rose by 2,000 EGP.',
      'Product cost rose by 800 EGP, which took some of that back.',
    ]);
  });
  it('with a cost missing, says which one and what else moved, never the change in profit', () => {
    expect(profitWhy(statement({ sales: 9000, cogs: null, ads: 4500 }), statement({ sales: 10000, cogs: 4000, ads: 2000 }), 'EGP')).toEqual([
      'Net profit cannot be compared yet, because not all of the product cost is known. This much is known:',
      'Ad spend rose by 2,500 EGP.',
      'Net sales fell by 1,000 EGP.',
    ]);
  });
  it.each([
    ['only the Unknown part could have moved', statement({ sales: 9000, cogs: null, ads: 1 }), statement({ sales: 9000, cogs: 3000, ads: 1 })],
    ['nothing moved', statement({ sales: 9000, cogs: 1, ads: 1 }), statement({ sales: 9000, cogs: 1, ads: 1 })],
  ])('says nothing when %s', (_name, now, before) => {
    expect(profitWhy(now, before, 'EGP')).toEqual([]);
  });
});
