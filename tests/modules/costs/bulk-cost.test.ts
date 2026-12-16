import { describe, expect, it } from 'vitest';

import { bulkNote, parseBulkNote, planBulkPercent, type BulkVariant } from '../../../src/modules/costs/bulk-cost.js';

const v = (id: string, over: Partial<BulkVariant> = {}): BulkVariant => ({
  variantId: id,
  productId: 'p',
  price: 200,
  hasCost: false,
  currentOverrideId: null,
  ...over,
});

describe('planBulkPercent (AHM-313)', () => {
  it('sets only variants with no cost, and never overwrites a known cost', () => {
    const plan = planBulkPercent([v('a'), v('b', { hasCost: true }), v('c')], 40, false);
    expect(plan.apply.map((r) => [r.variantId, r.amount])).toEqual([['a', 80], ['c', 80]]);
    expect(plan.skipped).toEqual([{ variantId: 'b', reason: 'HAS_COST' }]);
  });

  it('replaces known costs only when asked, and remembers which override it closes', () => {
    const plan = planBulkPercent([v('b', { hasCost: true, currentOverrideId: 'o1' })], 25, true);
    expect(plan.apply).toEqual([{ variantId: 'b', productId: 'p', amount: 50, closesOverrideId: 'o1' }]);
  });

  it('skips a variant without a price instead of setting it to 0', () => {
    const plan = planBulkPercent([v('a', { price: null }), v('b', { price: 0 })], 40, true);
    expect(plan.apply).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toEqual(['NO_PRICE', 'NO_PRICE']);
  });

  it('rounds to cents', () => {
    expect(planBulkPercent([v('a', { price: 99.99 })], 33, false).apply[0]!.amount).toBe(33);
  });

  it('writes and reads the batch note', () => {
    expect(parseBulkNote(bulkNote('b1', 35.5, 'o9'))).toEqual({ batchId: 'b1', percent: 35.5, closedOverrideId: 'o9' });
    expect(parseBulkNote(bulkNote('b1', 40, null))?.closedOverrideId).toBeNull();
    expect(parseBulkNote('a normal note')).toBeNull();
    expect(parseBulkNote(null)).toBeNull();
  });
});
