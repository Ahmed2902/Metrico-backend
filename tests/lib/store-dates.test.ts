import { describe, expect, it } from 'vitest';
import { comparisonRange, resolveAnalyticsWindows } from '../../src/lib/store-dates.js';

describe('resolveAnalyticsWindows', () => {
  it('uses completed store-local days and an equal previous comparison window', () => {
    const result = resolveAnalyticsWindows(
      { days: 7 },
      'Africa/Cairo',
      new Date('2026-09-03T18:00:00.000Z'),
    );

    expect(result.current.fromDate).toBe('2026-08-27');
    expect(result.current.toDate).toBe('2026-09-02');
    expect(result.comparison.fromDate).toBe('2026-08-20');
    expect(result.comparison.toDate).toBe('2026-08-26');
    expect(result.days).toBe(7);
  });

  it('builds the comparison directly before an explicit range', () => {
    const result = resolveAnalyticsWindows(
      { from: '2026-08-01', to: '2026-08-10', days: 30 },
      'UTC',
    );

    expect(result.current.fromDate).toBe('2026-08-01');
    expect(result.current.toDate).toBe('2026-08-10');
    expect(result.comparison.fromDate).toBe('2026-07-22');
    expect(result.comparison.toDate).toBe('2026-07-31');
    expect(result.days).toBe(10);
  });
});

describe('comparisonRange', () => {
  it('is the days just before unless last year is asked for', () => {
    expect(comparisonRange('2026-03-01', '2026-03-20')).toEqual({ from: '2026-02-09', to: '2026-02-28' });
    expect(comparisonRange('2026-03-01', '2026-03-20', 'year')).toEqual({ from: '2025-03-01', to: '2025-03-20' });
    expect(comparisonRange('2026-12-20', '2027-01-05', 'year')).toEqual({ from: '2025-12-20', to: '2026-01-05' });
  });

  it('takes 29 February to the 28th', () => {
    expect(comparisonRange('2028-02-01', '2028-02-29', 'year')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
  });
});

describe('a period with its own comparison', () => {
  it('compares a month with the whole month before when told to, and with the same number of days otherwise', () => {
    const december = { days: 31, from: '2026-12-01', to: '2026-12-31' };
    expect(resolveAnalyticsWindows(december, 'Africa/Cairo').comparison).toMatchObject({ fromDate: '2026-10-31', toDate: '2026-11-30' });
    expect(resolveAnalyticsWindows({ ...december, compareTo: { from: '2026-11-01', to: '2026-11-30' } }, 'Africa/Cairo').comparison).toMatchObject({ fromDate: '2026-11-01', toDate: '2026-11-30' });
  });
});
