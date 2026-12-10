import { describe, expect, it } from 'vitest';

import { daysInMonth, isoWeekday, MAX_ATTEMPTS, nextSendAfter, periodFor, retryDelayMs } from '../../../src/modules/report-schedules/schedule-time.js';

const daily = (hour: number, minute = 0) => ({ frequency: 'DAILY' as const, weekday: null, dayOfMonth: null, sendHour: hour, sendMinute: minute });
const weekly = (weekday: number, hour = 8) => ({ frequency: 'WEEKLY' as const, weekday, dayOfMonth: null, sendHour: hour, sendMinute: 0 });
const monthly = (dayOfMonth: number, hour = 8) => ({ frequency: 'MONTHLY' as const, weekday: null, dayOfMonth, sendHour: hour, sendMinute: 0 });
const iso = (d: Date) => d.toISOString();

describe('nextSendAfter', () => {
  it('daily: today if the time has not passed, otherwise tomorrow, in the store time zone', () => {
    // 08:00 in Cairo (UTC+2 in January) is 06:00Z.
    expect(iso(nextSendAfter(daily(8), 'Africa/Cairo', new Date('2026-01-10T05:00:00Z')))).toBe('2026-01-10T06:00:00.000Z');
    expect(iso(nextSendAfter(daily(8), 'Africa/Cairo', new Date('2026-01-10T06:00:00Z')))).toBe('2026-01-11T06:00:00.000Z');
  });
  it('is strictly after the moment given', () => {
    const exactly = new Date('2026-01-10T06:00:00Z');
    expect(nextSendAfter(daily(8), 'Africa/Cairo', exactly).getTime()).toBeGreaterThan(exactly.getTime());
  });
  it('uses the store date, not the UTC date, near midnight', () => {
    // 22:30Z on 10 March is 00:30 on 11 March in Cairo: the next 08:00 is on the 11th.
    expect(iso(nextSendAfter(daily(8), 'Africa/Cairo', new Date('2026-01-10T22:30:00Z')))).toBe('2026-01-11T06:00:00.000Z');
  });
  it('keeps the local time across a daylight-saving change (New York, 8am)', () => {
    expect(iso(nextSendAfter(daily(8), 'America/New_York', new Date('2026-03-07T14:00:00Z')))).toBe('2026-03-08T12:00:00.000Z'); // already EDT on the 8th
    expect(iso(nextSendAfter(daily(8), 'America/New_York', new Date('2026-03-07T00:00:00Z')))).toBe('2026-03-07T13:00:00.000Z'); // EST on the 7th
  });
  it('a time that does not exist (clocks jump 02:00 to 03:00) is sent when the clocks jump', () => {
    expect(iso(nextSendAfter(daily(2, 30), 'America/New_York', new Date('2026-03-08T00:00:00Z')))).toBe('2026-03-08T07:00:00.000Z');
  });
  it('a time that happens twice is sent the first time only', () => {
    // 01:30 on 1 Nov 2026 in New York occurs at 05:30Z (EDT) and again at 06:30Z (EST).
    expect(iso(nextSendAfter(daily(1, 30), 'America/New_York', new Date('2026-11-01T00:00:00Z')))).toBe('2026-11-01T05:30:00.000Z');
    expect(iso(nextSendAfter(daily(1, 30), 'America/New_York', new Date('2026-11-01T05:30:00Z')))).toBe('2026-11-02T06:30:00.000Z');
  });
  it('weekly: the chosen weekday (1 Monday ... 7 Sunday)', () => {
    expect(isoWeekday('2026-03-09')).toBe(1);
    expect(iso(nextSendAfter(weekly(1), 'UTC', new Date('2026-03-10T00:00:00Z')))).toBe('2026-03-16T08:00:00.000Z');
    expect(iso(nextSendAfter(weekly(7), 'UTC', new Date('2026-03-10T00:00:00Z')))).toBe('2026-03-15T08:00:00.000Z');
  });
  it('monthly: the chosen day, clamped to short months', () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(iso(nextSendAfter(monthly(31), 'UTC', new Date('2026-02-01T00:00:00Z')))).toBe('2026-02-28T08:00:00.000Z');
    expect(iso(nextSendAfter(monthly(31), 'UTC', new Date('2026-02-28T09:00:00Z')))).toBe('2026-03-31T08:00:00.000Z');
    expect(iso(nextSendAfter(monthly(1), 'UTC', new Date('2026-12-15T00:00:00Z')))).toBe('2027-01-01T08:00:00.000Z');
  });
});

describe('periodFor: whole completed store-local days before the send date', () => {
  it('daily is yesterday, by store date', () => {
    expect(periodFor('DAILY', new Date('2026-03-10T22:30:00Z'), 'Africa/Cairo')).toEqual({ from: '2026-03-10', to: '2026-03-10' });
    expect(periodFor('DAILY', new Date('2026-03-10T08:00:00Z'), 'UTC')).toEqual({ from: '2026-03-09', to: '2026-03-09' });
  });
  it('weekly is the seven days before the send date', () => {
    expect(periodFor('WEEKLY', new Date('2026-03-16T08:00:00Z'), 'UTC')).toEqual({ from: '2026-03-09', to: '2026-03-15' });
  });
  it('monthly is the previous calendar month, across a year end and in a leap year', () => {
    expect(periodFor('MONTHLY', new Date('2026-04-02T08:00:00Z'), 'UTC')).toEqual({ from: '2026-03-01', to: '2026-03-31' });
    expect(periodFor('MONTHLY', new Date('2027-01-01T08:00:00Z'), 'UTC')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodFor('MONTHLY', new Date('2028-03-01T08:00:00Z'), 'UTC')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
});

describe('retry backoff', () => {
  it('doubles from five minutes and the fifth attempt is the last', () => {
    expect([1, 2, 3, 4].map((n) => retryDelayMs(n) / 60_000)).toEqual([5, 10, 20, 40]);
    expect(MAX_ATTEMPTS).toBe(5);
  });
});
