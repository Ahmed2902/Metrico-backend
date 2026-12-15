import { describe, expect, it } from 'vitest';

import { alignSeries, buildMetric, changeTone, metricChange } from '../../../src/modules/analytics-core/index.js';

describe('metric shape (AHM-315)', () => {
  it('computes the change against the previous period', () => {
    const m = buildMetric({ value: 120, previous: 100, goodWhen: 'up' });
    expect(m).toMatchObject({ value: 120, previous: 100, change: { absolute: 20, percent: 20 }, state: 'MEASURED' });
  });

  it('keeps a previous period with no data as null, never 0', () => {
    const m = buildMetric({ value: 120, previous: null, goodWhen: 'up' });
    expect(m.previous).toBeNull();
    expect(m.change).toBeNull();
    expect(changeTone(m)).toBe('flat');
  });

  it('has no percent when the previous value is exactly 0', () => {
    expect(metricChange(50, 0)).toEqual({ absolute: 50, percent: null });
  });

  it('a value that is not known is Unknown with a null value, and carries the known part', () => {
    const m = buildMetric({ value: null, knownValue: 40, previous: 30, goodWhen: 'down' });
    expect(m).toMatchObject({ value: null, knownValue: 40, state: 'UNKNOWN', change: null });
  });

  it('colours a revenue metric green when it rises and a cost metric green when it falls', () => {
    const revenueUp = buildMetric({ value: 120, previous: 100, goodWhen: 'up' });
    const costUp = buildMetric({ value: 120, previous: 100, goodWhen: 'down' });
    const costDown = buildMetric({ value: 80, previous: 100, goodWhen: 'down' });
    const flat = buildMetric({ value: 100, previous: 100, goodWhen: 'down' });
    expect(changeTone(revenueUp)).toBe('good');
    expect(changeTone(costUp)).toBe('bad');
    expect(changeTone(costDown)).toBe('good');
    expect(changeTone(flat)).toBe('flat');
  });

  it('gives a share of the parent total only when both are known and the parent is not 0', () => {
    expect(buildMetric({ value: 25, shareOf: 100, goodWhen: 'down' }).share).toBe(25);
    expect(buildMetric({ value: 25, shareOf: 0, goodWhen: 'down' }).share).toBeNull();
    expect(buildMetric({ value: null, shareOf: 100, goodWhen: 'down' }).share).toBeNull();
    expect(buildMetric({ value: 25, shareOf: null, goodWhen: 'down' }).share).toBeNull();
  });

  it('lines the previous period up by day and leaves missing days as null points', () => {
    const series = alignSeries({
      dates: ['2026-03-04', '2026-03-05', '2026-03-06'],
      values: new Map([['2026-03-04', 10], ['2026-03-06', 30]]),
      previousDates: ['2026-03-01', '2026-03-02', '2026-03-03'],
      previousValues: new Map([['2026-03-01', 5], ['2026-03-02', 0]]),
    });
    expect(series.current).toEqual([
      { date: '2026-03-04', value: 10 },
      { date: '2026-03-05', value: null },
      { date: '2026-03-06', value: 30 },
    ]);
    expect(series.previous).toEqual([
      { date: '2026-03-01', value: 5 },
      { date: '2026-03-02', value: 0 },
      { date: '2026-03-03', value: null },
    ]);
  });

  it('keeps the previous series the same length when there is no previous period', () => {
    const series = alignSeries({ dates: ['2026-03-04', '2026-03-05'], values: new Map([['2026-03-04', 1]]) });
    expect(series.previous).toEqual([
      { date: '2026-03-04', value: null },
      { date: '2026-03-05', value: null },
    ]);
  });
});
