import { describe, expect, it } from 'vitest';
import {
  DAILY_SYNC_LOCAL_HOUR,
  dailySyncInstant,
  nextDailySyncInstant,
  reportingMonthWindow,
  reportingWeekWindow,
  resolveStoreLocalInstant,
  startOfReportingWeek,
  storeDate,
} from '../../../src/modules/intelligence/intelligence.dates.js';

// FXT-TZ-001 — TZ-01..TZ-05, SYNC-07/SYNC-08.
const iso = (d: Date) => d.toISOString();

describe('FXT-TZ-001 daily sync schedule (03:00 store-local)', () => {
  it('uses 03:00 for every provider', () => {
    expect(DAILY_SYNC_LOCAL_HOUR).toBe(3);
  });

  it('maps the same local wall time to distinct UTC instants per timezone', () => {
    expect(iso(dailySyncInstant('2026-01-15', 'Africa/Cairo').instant)).toBe(
      '2026-01-15T01:00:00.000Z',
    );
    expect(iso(dailySyncInstant('2026-01-15', 'America/New_York').instant)).toBe(
      '2026-01-15T08:00:00.000Z',
    );
    expect(iso(dailySyncInstant('2026-01-15', 'Asia/Tokyo').instant)).toBe(
      '2026-01-14T18:00:00.000Z',
    );
    expect(iso(dailySyncInstant('2026-01-15', 'UTC').instant)).toBe('2026-01-15T03:00:00.000Z');
  });

  it('does not use a fixed offset across DST (New York winter vs summer)', () => {
    expect(iso(dailySyncInstant('2026-01-15', 'America/New_York').instant)).toBe(
      '2026-01-15T08:00:00.000Z',
    );
    expect(iso(dailySyncInstant('2026-07-15', 'America/New_York').instant)).toBe(
      '2026-07-15T07:00:00.000Z',
    );
  });

  it('runs at the next valid local instant when 03:00 does not exist', () => {
    const gap = resolveStoreLocalInstant('2026-03-08', 2, 30, 'America/New_York');
    expect(gap.resolution).toBe('gap-shifted');
    expect(iso(gap.instant)).toBe('2026-03-08T07:00:00.000Z'); // 03:00 EDT, the first valid instant
    // New York 03:00 itself exists after the gap.
    const sync = dailySyncInstant('2026-03-08', 'America/New_York');
    expect(sync.resolution).toBe('exact');
    expect(iso(sync.instant)).toBe('2026-03-08T07:00:00.000Z');
  });

  it('runs once, at the first occurrence, when 03:00 occurs twice', () => {
    // Repeated local time (DST overlap): assert the first-occurrence rule with 01:30 in New York.
    const overlap = resolveStoreLocalInstant('2026-11-01', 1, 30, 'America/New_York');
    expect(overlap.resolution).toBe('repeated-first');
    expect(iso(overlap.instant)).toBe('2026-11-01T05:30:00.000Z'); // first 01:30 (EDT), not 06:30Z (EST)
  });

  it('computes the next daily sync strictly after now from the store timezone', () => {
    const before = new Date('2026-01-15T00:30:00.000Z'); // 02:30 Cairo
    expect(iso(nextDailySyncInstant(before, 'Africa/Cairo'))).toBe('2026-01-15T01:00:00.000Z');
    const after = new Date('2026-01-15T01:00:00.000Z'); // exactly 03:00 Cairo
    expect(iso(nextDailySyncInstant(after, 'Africa/Cairo'))).toBe('2026-01-16T01:00:00.000Z');
  });
});

describe('FXT-TZ-001 reporting boundaries (Sunday-Saturday, store timezone)', () => {
  it('starts weeks on Sunday', () => {
    expect(startOfReportingWeek('2026-12-02')).toBe('2026-11-29'); // Wednesday
    expect(startOfReportingWeek('2026-11-29')).toBe('2026-11-29'); // Sunday
    expect(startOfReportingWeek('2026-12-05')).toBe('2026-11-29'); // Saturday
  });

  it('crosses month and year boundaries', () => {
    const w = reportingWeekWindow('2026-12-31', 'UTC'); // Thursday
    expect(w.fromDate).toBe('2026-12-27');
    expect(w.toDate).toBe('2027-01-02');
  });

  it('derives week instants from the store timezone', () => {
    const w = reportingWeekWindow('2026-12-02', 'Africa/Cairo');
    expect(iso(w.instantFrom)).toBe('2026-11-28T22:00:00.000Z'); // Sunday 00:00 Cairo (UTC+2)
    expect(iso(w.instantTo)).toBe('2026-12-05T21:59:59.999Z');
  });

  it('keeps a week 23 or 25 hours longer across DST transitions', () => {
    const w = reportingWeekWindow('2026-03-08', 'America/New_York'); // spring forward Sunday
    expect(w.fromDate).toBe('2026-03-08');
    expect(w.instantTo.getTime() + 1 - w.instantFrom.getTime()).toBe(7 * 86_400_000 - 3_600_000);
    const fall = reportingWeekWindow('2026-11-01', 'America/New_York');
    expect(fall.instantTo.getTime() + 1 - fall.instantFrom.getTime()).toBe(
      7 * 86_400_000 + 3_600_000,
    );
  });

  it('builds month windows including December -> January', () => {
    const dec = reportingMonthWindow('2026-12-15', 'UTC');
    expect(dec.fromDate).toBe('2026-12-01');
    expect(dec.toDate).toBe('2026-12-31');
    const feb = reportingMonthWindow('2028-02-10', 'UTC');
    expect(feb.toDate).toBe('2028-02-29');
  });

  it('persists UTC and renders/aggregates in store-local time', () => {
    const instant = new Date('2026-12-31T22:30:00.000Z');
    expect(storeDate(instant, 'UTC')).toBe('2026-12-31');
    expect(storeDate(instant, 'Africa/Cairo')).toBe('2027-01-01');
    expect(storeDate(instant, 'America/Los_Angeles')).toBe('2026-12-31');
  });
});
