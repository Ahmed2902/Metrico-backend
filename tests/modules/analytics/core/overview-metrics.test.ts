import { describe, expect, it } from 'vitest';
import { buildOverviewMetrics } from '../../../../src/modules/analytics/core/overview-metrics.js';

const commerce = (orders: number, net: number) => ({
  orders,
  // What was paid is more than what was sold: VAT and shipping. No figure here may use it.
  netOrderValue: net * 1.3,
  netSales: net as number | null,
  knownNetSales: net,
  aov: orders > 0 ? net / orders : null,
  units: orders * 2,
  refunds: 10,
});
const profit = (after: number | null, spend: number) => ({
  contributionBeforeAds: after === null ? null : after + spend,
  contributionAfterAds: after,
  adSpend: spend,
});

describe('buildOverviewMetrics', () => {
  it('gives change and goodWhen for a normal period', () => {
    const m = buildOverviewMetrics({
      current: { commerce: commerce(10, 1000), profit: profit(300, 200), ads: { evidenceAvailable: true, spend: 200 } },
      comparison: { commerce: commerce(8, 800), profit: profit(200, 200), ads: { evidenceAvailable: true, spend: 200 } },
    });
    expect(m.revenue).toMatchObject({ value: 1000, previous: 800, goodWhen: 'up', state: 'MEASURED' });
    expect(m.revenue!.change).toEqual({ absolute: 200, percent: 25 });
    expect(m.refunds!.goodWhen).toBe('down');
    expect(m.blendedRoas!.value).toBe(5);
  });

  it('says at least, not a total, when one order cannot be read, and gives no return on ad spend', () => {
    const m = buildOverviewMetrics({
      current: { commerce: { ...commerce(10, 1000), netSales: null, knownNetSales: 900 }, profit: profit(300, 200), ads: { evidenceAvailable: true, spend: 200 } },
      comparison: { commerce: commerce(8, 800), profit: profit(200, 200), ads: { evidenceAvailable: true, spend: 200 } },
    });
    expect(m.revenue).toMatchObject({ value: null, knownValue: 900, state: 'UNKNOWN' });
    expect(m.blendedRoas!.value).toBeNull();
  });

  it('keeps a previous period with no orders as null, never 0', () => {
    const m = buildOverviewMetrics({
      current: { commerce: commerce(10, 1000), profit: profit(300, 200), ads: { evidenceAvailable: true, spend: 200 } },
      comparison: { commerce: commerce(0, 0), profit: profit(0, 0), ads: { evidenceAvailable: false, spend: 0 } },
    });
    expect(m.revenue!.previous).toBeNull();
    expect(m.revenue!.change).toBeNull();
    expect(m.adSpend!.previous).toBeNull();
  });

  it('is Unknown, not 0, without ad evidence or a product cost', () => {
    const m = buildOverviewMetrics({
      current: { commerce: commerce(10, 1000), profit: profit(null, 0), ads: { evidenceAvailable: false, spend: 0 } },
      comparison: { commerce: commerce(8, 800), profit: profit(null, 0), ads: { evidenceAvailable: false, spend: 0 } },
    });
    expect(m.adSpend).toMatchObject({ value: null, state: 'UNKNOWN' });
    expect(m.blendedRoas).toMatchObject({ value: null, state: 'UNKNOWN' });
    expect(m.contributionAfterAds).toMatchObject({ value: null, state: 'UNKNOWN' });
  });
});

describe('buildOverviewMetrics series', () => {
  it('attaches the series by metric key and leaves the others null', () => {
    const series = { current: [{ date: '2026-12-02', value: 5 }], previous: [{ date: '2026-12-01', value: null }] };
    const m = buildOverviewMetrics({
      current: { commerce: commerce(10, 1000), profit: profit(300, 200), ads: { evidenceAvailable: true, spend: 200 } },
      comparison: { commerce: commerce(8, 800), profit: profit(200, 200), ads: { evidenceAvailable: true, spend: 200 } },
      series: { revenue: series },
    });
    expect(m.revenue!.series).toEqual(series);
    expect(m.contributionAfterAds!.series).toBeNull();
  });
});
