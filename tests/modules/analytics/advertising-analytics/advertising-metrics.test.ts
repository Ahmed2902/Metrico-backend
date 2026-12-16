import { describe, expect, it } from 'vitest';
import { aggregateMeta, emptyMetaMetrics } from '../../../../src/modules/analytics-core/index.js';
import {
  advertisingPeriods,
  buildAdvertisingMetrics,
} from '../../../../src/modules/analytics/advertising-analytics/advertising-metrics.js';

const row = (date: string, spend: number, purchases: number | null, value: number | null) =>
  ({
    date: new Date(`${date}T00:00:00.000Z`),
    spend,
    impressions: 1000,
    clicks: 50,
    actions:
      purchases === null || value === null
        ? []
        : [
            { kind: 'ACTION', actionType: 'purchase', value: purchases },
            { kind: 'ACTION_VALUE', actionType: 'purchase', value },
          ],
    conversionsAvailable: purchases !== null,
    conversionValueAvailable: value !== null,
    frequency: null,
  }) as never;

describe('buildAdvertisingMetrics', () => {
  it('gives change, goodWhen and a daily series aligned with the previous period', () => {
    const currentRows = [row('2026-12-03', 100, 4, 400), row('2026-12-04', 100, 6, 600)];
    const previousRows = [row('2026-12-01', 100, 2, 200)];
    const windows = {
      current: { fromDate: '2026-12-03', toDate: '2026-12-04' },
      comparison: { fromDate: '2026-12-01', toDate: '2026-12-02' },
    };
    const m = buildAdvertisingMetrics(
      aggregateMeta(currentRows),
      aggregateMeta(previousRows),
      advertisingPeriods([...previousRows, ...currentRows], windows),
    );
    expect(m.spend).toMatchObject({ value: 200, previous: 100, goodWhen: 'down' });
    expect(m.purchases!.series!.current.map((p) => p.value)).toEqual([4, 6]);
    // The second previous day has no rows: a null point, not 0.
    expect(m.spend!.series!.previous.map((p) => p.value)).toEqual([100, null]);
    expect(m.cpm!.goodWhen).toBe('down');
  });

  it('keeps an unreported field Unknown, never 0', () => {
    const rows = [row('2026-12-03', 100, null, null)];
    const m = buildAdvertisingMetrics(aggregateMeta(rows), emptyMetaMetrics());
    expect(m.purchases).toMatchObject({ value: null, state: 'UNKNOWN' });
    expect(m.providerRoas).toMatchObject({ value: null, state: 'UNKNOWN' });
    expect(m.spend).toMatchObject({ value: 100, state: 'MEASURED', previous: null, change: null });
  });

  it('is Unknown when nothing was reported in the range', () => {
    const m = buildAdvertisingMetrics(emptyMetaMetrics(), emptyMetaMetrics());
    expect(m.spend).toMatchObject({ value: null, state: 'UNKNOWN' });
  });
});
