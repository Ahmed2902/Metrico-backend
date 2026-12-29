import { describe, expect, it } from 'vitest';

import { totalSalesValue } from '../../src/lib/ad-sales-value.js';

const row = (conversions: number | null, conversionValue: number | null) => ({ conversions, conversionValue });

describe('the sales value of many ad rows', () => {
  it('adds the rows up, and a day without sales misses nothing', () => {
    expect(totalSalesValue([row(2, 300), row(null, null), row(0, null), row(1, 50)])).toBe(350);
    expect(totalSalesValue([row(0, 0)])).toBe(0);
  });

  it('is Unknown when a row has sales without a value, never the part that is known', () => {
    expect(totalSalesValue([row(2, 300), row(1, null)])).toBeNull();
  });

  it('is Unknown when nothing reports a value', () => {
    expect(totalSalesValue([])).toBeNull();
    expect(totalSalesValue([row(null, null)])).toBeNull();
  });
});
