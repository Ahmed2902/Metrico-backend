import { describe, expect, it } from 'vitest';

import { productEconomics, productMarginPct, withMargin } from '../../../../src/modules/analytics-core/metrics/product-contribution.js';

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

describe('productMarginPct (AHM-267)', () => {
  it('is contribution over net revenue, as a percent', () => {
    expect(productMarginPct(260, 380)).toBe(68.42);
  });

  it('keeps a negative margin: a product that loses money', () => {
    expect(productMarginPct(-50, 200)).toBe(-25);
  });

  it('is Unknown, never 0, when the contribution is Unknown', () => {
    expect(productMarginPct(null, 380)).toBeNull();
  });

  it('is Unknown when there is no net revenue to divide by', () => {
    expect(productMarginPct(0, 0)).toBeNull();
    expect(productMarginPct(10, 0)).toBeNull();
  });

  it('is a real 0 when a product exactly breaks even', () => {
    expect(productMarginPct(0, 100)).toBe(0);
  });

  it('adds the margin beside the metrics without changing them', () => {
    const metrics = { netProductRevenue: 380, contributionBeforeAds: 260, cogs: 120 };
    expect(withMargin(metrics)).toEqual({ ...metrics, marginPct: 68.42 });
  });
});
