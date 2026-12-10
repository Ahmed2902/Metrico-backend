import { describe, expect, it } from 'vitest';

import { productEconomics } from '../../../../src/modules/analytics-core/metrics/product-contribution.js';

const base = { productRevenue: 500, refunds: 100, rawCogs: 120, costCoveredUnits: 4, costRelevantUnits: 4, factRevenueNet: 380, revenueUnknownLines: 0 };

describe('productEconomics (AHM-241)', () => {
  it('uses the canonical net revenue and cost when every line is known', () => {
    expect(productEconomics(base)).toEqual({ netProductRevenue: 380, cogs: 120, costCoverage: 1, contributionBeforeAds: 260 });
  });

  it('is Unknown when any sold unit has no cost, and reports the coverage', () => {
    expect(productEconomics({ ...base, costCoveredUnits: 3 })).toMatchObject({ cogs: null, costCoverage: 0.75, contributionBeforeAds: null });
  });

  it('is Unknown when any line revenue is Unknown, and shows only the display estimate for revenue', () => {
    expect(productEconomics({ ...base, revenueUnknownLines: 1 })).toMatchObject({ netProductRevenue: 400, contributionBeforeAds: null });
  });

  it('is Unknown for a product with no line rows yet, never a free cost', () => {
    expect(productEconomics({ ...base, rawCogs: 0, costCoveredUnits: 0, factRevenueNet: 0, revenueUnknownLines: 2 })).toMatchObject({ cogs: null, costCoverage: 0, contributionBeforeAds: null });
  });

  it('keeps a genuine zero cost: a fully reversed line costs nothing and is known', () => {
    expect(productEconomics({ ...base, rawCogs: 0 })).toMatchObject({ cogs: 0, contributionBeforeAds: 380 });
  });
});
