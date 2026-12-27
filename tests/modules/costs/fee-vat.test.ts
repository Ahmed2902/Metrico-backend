import { describe, expect, it } from 'vitest';

import { feeCost, feeParts } from '../../../src/modules/costs/fee-vat.js';

describe('the VAT of a fee', () => {
  it('splits a fee with the VAT inside or on top, and says nothing when nobody said it', () => {
    expect(feeParts(114, { vat: 'INSIDE', percent: 14 })).toEqual({ net: 100, vat: 14, paid: 114 });
    expect(feeParts(100, { vat: 'ON_TOP', percent: 14 })).toEqual({ net: 100, vat: 14, paid: 114 });
    expect(feeParts(100, { vat: 'NONE', percent: null })).toEqual({ net: 100, vat: 0, paid: 100 });
    expect(feeParts(100, { vat: null, percent: null })).toEqual({ net: null, vat: null, paid: 100 });
  });

  it('counts VAT as a cost only for a business that does not get it back', () => {
    expect(feeCost(100, { vat: 'ON_TOP', percent: 14 }, false)).toBe(114);
    expect(feeCost(100, { vat: 'ON_TOP', percent: 14 }, true)).toBe(100);
    expect(feeCost(114, { vat: 'INSIDE', percent: 14 }, true)).toBe(100);
    expect(feeCost(114, { vat: 'INSIDE', percent: 14 }, false)).toBe(114);
    expect(feeCost(100, { vat: 'ON_TOP', percent: 14 }, null)).toBe(100);
    expect(feeCost(100, { vat: null, percent: null }, true)).toBe(100);
  });
});
