import { describe, expect, it } from 'vitest';
import { buildOverviewMetrics, overviewMissing } from '../../../../src/modules/analytics/core/overview-metrics.js';
import { readOverviewSeries } from '../../../../src/modules/analytics/core/overview-series.js';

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

  it('says what the sales, the spend and the profit lack, each on the figures made of them', () => {
    const tax = { code: 'TAX_NOT_READ', count: null, fixPath: '/app/integrations#shopify-integration' };
    const cost = { code: 'PRODUCT_COST', count: null, fixPath: '/app/finance?tab=costs' };
    const ads = { code: 'ADS_STOPPED', count: null, fixPath: '/app/integrations#meta-integration' };
    expect(overviewMissing(null, { contributionBeforeAds: null, unknownReasons: { netProductRevenue: 'TAX_NOT_READ', contributionBeforeAds: 'MISSING_COST' } })).toEqual({ sales: [tax], profit: [cost] });
    expect(overviewMissing(null, { contributionBeforeAds: 5 }).sales[0]!.code).toBe('REFUND_WITHOUT_PRODUCT');
    expect(overviewMissing(100, { contributionBeforeAds: null, unknownReasons: { contributionBeforeAds: 'RECALCULATING' } })).toEqual({ sales: [], profit: [] });
    const side = { commerce: commerce(10, 1000), profit: profit(null, 0), ads: { evidenceAvailable: false, spend: 0 } };
    const m = buildOverviewMetrics({ current: side, comparison: side, missing: { sales: [tax], profit: [cost], adSpend: [ads] } });
    expect([m.revenue!.missing, m.adSpend!.missing, m.blendedRoas!.missing, m.contributionAfterAds!.missing]).toEqual([[tax], [ads], [tax, ads], [cost, ads]]);
    expect(m.orders).not.toHaveProperty('missing');
    // The average order value is known here, so it lacks nothing.
    expect(m.aov).not.toHaveProperty('missing');
  });

  it('draws a day that is not whole with what was read of it', async () => {
    const row = (day: string, over: object) => ({ period: 'CURRENT' as const, segment: 'NEW' as const, day, orders: 2, sales: 200, unreadSales: 0, net: 180, unreadNet: 0, ...over });
    const day = (date: string) => ({ fromDate: date, toDate: date, instantFrom: new Date(`${date}T00:00:00Z`), instantTo: new Date(`${date}T23:59:59Z`), metaFrom: new Date(date), metaTo: new Date(date) });
    const series = await readOverviewSeries(
      { getOrders: async () => [], getOrderSales: async () => [row('2026-03-03', { orders: 3, unreadSales: 1, unreadNet: 1 }), row('2026-03-04', {}), row('2026-03-05', { orders: 1, sales: 0, unreadSales: 1, net: 0, unreadNet: 1 })] } as never,
      {} as never,
      { id: 's1', currencyCode: 'EGP', ianaTimezone: 'UTC' } as never,
      { current: { ...day('2026-03-03'), toDate: '2026-03-05' }, comparison: day('2026-03-02') } as never,
      new Map([['2026-03-03', 50], ['2026-03-04', null], ['2026-03-05', null]]),
      new Map([['2026-03-04', 30], ['2026-03-05', 0]]),
    );
    expect(series.revenue!.current).toEqual([{ date: '2026-03-03', value: null, knownValue: 180 }, { date: '2026-03-04', value: 180 }, { date: '2026-03-05', value: null }]);
    expect(series.aov!.current).toEqual([{ date: '2026-03-03', value: null, knownValue: 100 }, { date: '2026-03-04', value: 100 }, { date: '2026-03-05', value: null }]);
    expect(series.adSpend!.current).toEqual([{ date: '2026-03-03', value: 50 }, { date: '2026-03-04', value: null, knownValue: 30 }, { date: '2026-03-05', value: null }]);
    expect(series.blendedRoas!.current).toEqual([{ date: '2026-03-03', value: null, knownValue: 3.6 }, { date: '2026-03-04', value: null, knownValue: 6 }, { date: '2026-03-05', value: null }]);
  });
});
