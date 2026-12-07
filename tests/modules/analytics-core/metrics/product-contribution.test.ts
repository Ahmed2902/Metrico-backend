import { describe, expect, it } from 'vitest';

import { REQUIRED_COST_COVERAGE, costCoverageIsComplete, emptyProductMetrics, totalProductMetrics, type ProductMetrics } from '../../../../src/modules/analytics-core/index.js';

const product = (over: Partial<ProductMetrics>): ProductMetrics => ({
  ...emptyProductMetrics(),
  orderCount: 5,
  soldUnits: 10,
  productRevenue: 1000,
  netProductRevenue: 1000,
  netUnits: 10,
  cogs: 400,
  costCoverage: 1,
  contributionBeforeAds: 600,
  ...over,
});

describe('product contribution needs every cost (AHM-185)', () => {
  it('treats only full coverage as complete', () => {
    expect(REQUIRED_COST_COVERAGE).toBe(1);
    expect(costCoverageIsComplete(1)).toBe(true);
    expect(costCoverageIsComplete(0.99)).toBe(false);
    expect(costCoverageIsComplete(0.8)).toBe(false);
    expect(costCoverageIsComplete(0)).toBe(false);
  });

  it('shows the total profit when every product is fully costed', () => {
    const total = totalProductMetrics([product({}), product({ cogs: 100, contributionBeforeAds: 900 })]);
    expect(total).toMatchObject({ cogs: 500, costCoverage: 1, contributionBeforeAds: 1500 });
  });

  it('shows Unknown, with the coverage, when one product is missing a single cost', () => {
    // 90% of the units are costed overall. The old rule showed a profit here and counted the rest as free.
    const total = totalProductMetrics([product({}), product({ cogs: null, costCoverage: 0.8, contributionBeforeAds: null })]);
    expect(total.cogs).toBeNull();
    expect(total.contributionBeforeAds).toBeNull();
    expect(total.costCoverage).toBeCloseTo(0.9, 5);
  });
});
