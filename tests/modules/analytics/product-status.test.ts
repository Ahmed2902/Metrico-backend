import { describe, expect, it } from 'vitest';
import { breakEvenRoas, filterCounts, matchesFilter, productTags, productAdvice, returnRatePct } from '../../../src/modules/analytics/product-leaderboard/product-status.js';

const stock = (over: Partial<{ available: number | null; atRisk: boolean; state: 'KNOWN' | 'UNKNOWN' }> = {}) => ({ available: 10, atRisk: false, state: 'KNOWN' as const, ...over });

describe('Products list quick filters (AHM-310)', () => {
  it('tags a product that sold as SELLING and one that sold only before as STALLED', () => {
    expect(productTags({ soldUnits: 3, refundedUnits: 0, comparisonSoldUnits: 0, stock: null }, 5)).toEqual(['SELLING']);
    expect(productTags({ soldUnits: 0, refundedUnits: 0, comparisonSoldUnits: 4, stock: null }, 5)).toEqual(['STALLED']);
  });

  it('tags low and out of stock only from a known forecast, never from Unknown stock', () => {
    expect(productTags({ soldUnits: 3, refundedUnits: 0, comparisonSoldUnits: 0, stock: stock({ atRisk: true }) }, null)).toContain('LOW_STOCK');
    expect(productTags({ soldUnits: 3, refundedUnits: 0, comparisonSoldUnits: 0, stock: stock({ available: 0 }) }, null)).toContain('OUT_OF_STOCK');
    expect(productTags({ soldUnits: 3, refundedUnits: 0, comparisonSoldUnits: 0, stock: stock({ state: 'UNKNOWN', available: null, atRisk: true }) }, null)).toEqual(['SELLING']);
  });

  it('flags a high return rate only above the store rate by the margin and on enough units', () => {
    expect(productTags({ soldUnits: 10, refundedUnits: 4, comparisonSoldUnits: 0, stock: null }, 10)).toContain('HIGH_RETURN_RATE');
    expect(productTags({ soldUnits: 10, refundedUnits: 2, comparisonSoldUnits: 0, stock: null }, 10)).not.toContain('HIGH_RETURN_RATE');
    expect(productTags({ soldUnits: 3, refundedUnits: 3, comparisonSoldUnits: 0, stock: null }, 10)).not.toContain('HIGH_RETURN_RATE');
    expect(productTags({ soldUnits: 10, refundedUnits: 9, comparisonSoldUnits: 0, stock: null }, null)).not.toContain('HIGH_RETURN_RATE');
  });

  it('counts chips that match the rows each filter returns', () => {
    const rows = [
      productTags({ soldUnits: 10, refundedUnits: 5, comparisonSoldUnits: 0, stock: stock({ atRisk: true }) }, 10),
      productTags({ soldUnits: 0, refundedUnits: 0, comparisonSoldUnits: 2, stock: null }, 10),
      productTags({ soldUnits: 4, refundedUnits: 0, comparisonSoldUnits: 0, stock: stock({ available: 0 }) }, 10),
    ];
    const counts = filterCounts(rows);
    expect(counts).toEqual({ ALL: 3, SELLING: 2, STALLED: 1, LOW_STOCK: 2, HIGH_RETURN_RATE: 1, NO_SALES: 0 });
    for (const filter of ['SELLING', 'STALLED', 'LOW_STOCK', 'HIGH_RETURN_RATE'] as const) {
      expect(rows.filter((tags) => matchesFilter(tags, filter)).length).toBe(counts[filter]);
    }
  });

  it('tags a product with no sales in either window as NO_SALES', () => {
    const tags = productTags({ soldUnits: 0, refundedUnits: 0, comparisonSoldUnits: 0, stock: null }, 5);
    expect(tags).toEqual(['NO_SALES']);
    expect(filterCounts([tags]).NO_SALES).toBe(1);
  });

  it('gives one plain next step per product, most urgent first', () => {
    expect(productAdvice(['OUT_OF_STOCK', 'STALLED'])).toBe('RESTOCK');
    expect(productAdvice(['SELLING', 'LOW_STOCK'])).toBe('RESTOCK_SOON');
    expect(productAdvice(['SELLING', 'HIGH_RETURN_RATE'])).toBe('CHECK_RETURNS');
    expect(productAdvice(['STALLED'])).toBe('REVIEW_STALLED');
    expect(productAdvice(['SELLING'])).toBeNull();
    expect(productAdvice(['NO_SALES'])).toBeNull();
  });

  it('has no return rate with nothing sold, and no break-even ROAS without a positive contribution', () => {
    expect(returnRatePct(0, 0)).toBeNull();
    expect(returnRatePct(8, 2)).toBe(25);
    expect(breakEvenRoas(null)).toBeNull();
    expect(breakEvenRoas(0)).toBeNull();
    expect(breakEvenRoas(-0.1)).toBeNull();
    expect(breakEvenRoas(0.4)).toBe(2.5);
  });
});
