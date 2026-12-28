import { describe, expect, it } from 'vitest';

import { monthPace, type PaceDay } from '../../../src/modules/business-performance/month-pace.js';

const day = (n: number, over: Partial<PaceDay> = {}): PaceDay => ({ date: `2026-12-${String(n).padStart(2, '0')}`, netRevenue: 100, adSpend: 20, contributionAfterAds: 30, fixedCosts: 10, oneOffExpenses: 0, ...over });
const days = (upTo: number, over: (n: number) => Partial<PaceDay> = () => ({})) => Array.from({ length: upTo }, (_, i) => day(i + 1, over(i + 1)));
const noGoals = { monthlyRevenueTarget: null, targetMarginPercent: null };

describe('month-to-date pace (AHM-295)', () => {
  it('projects the average of completed days over the days left', () => {
    const out = monthPace({ today: '2026-12-10', days: days(10), goals: { monthlyRevenueTarget: 3000, targetMarginPercent: null } });
    expect(out.state).toBe('PROJECTED');
    if (out.state !== 'PROJECTED') return;
    expect(out.sales).toEqual({ actual: 1000, projected: 3100 });
    expect(out.adSpend.projected).toBe(620);
    // Fixed costs for the whole month: 10 a day over 31 days.
    expect(out.netProfit.projected).toBe(Math.round((930 - 310) * 100) / 100);
    expect(out.target).toEqual({ status: 'AHEAD', gap: 100, target: 3000 });
  });

  it('expects the rest of today, so a store exactly on its target is on it at any hour', () => {
    // 9 full days of 100 and a quarter of today's 100, at 6 in the morning. Target 3,100 = 31 x 100.
    const morning = [...days(9), day(10, { netRevenue: 25, adSpend: 5, contributionAfterAds: 7.5 })];
    const out = monthPace({ today: '2026-12-10', todayLeft: 0.75, days: morning, goals: { monthlyRevenueTarget: 3100, targetMarginPercent: null } });
    if (out.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(out.sales).toEqual({ actual: 925, projected: 3100 });
    expect(out.adSpend.projected).toBe(620);
    expect(out.contributionAfterAds.projected).toBe(930);
    expect(out.target).toMatchObject({ gap: 0 });
    expect(out.target?.status).not.toBe('BEHIND');
  });

  it('equals the actual on the last day of the month', () => {
    const out = monthPace({ today: '2026-12-31', days: days(31), goals: noGoals });
    if (out.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(out.sales.projected).toBe(out.sales.actual);
    expect(out.netProfit.projected).toBe(out.netProfit.actual);
  });

  it('says too early with fewer than 3 full days', () => {
    expect(monthPace({ today: '2026-12-03', days: days(3), goals: noGoals }).state).toBe('TOO_EARLY');
  });

  it('shows the projection without a comparison when no target is set', () => {
    const out = monthPace({ today: '2026-12-10', days: days(10), goals: noGoals });
    if (out.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(out.target).toBeNull();
  });

  it('is Unknown, never 0, when a day has an Unknown figure', () => {
    const out = monthPace({ today: '2026-12-10', days: days(10, (n) => (n === 4 ? { adSpend: null } : {})), goals: noGoals });
    if (out.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(out.adSpend).toEqual({ actual: null, projected: null });
    expect(out.sales.projected).toBe(3100);
  });

  it('shapes the projection by weekday once there are four weeks of history', () => {
    const history = Array.from({ length: 28 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 10, 12 + i)).toISOString().slice(0, 10);
      return { ...day(1), date, netRevenue: new Date(`${date}T00:00:00Z`).getUTCDay() === 5 ? 300 : 100 };
    });
    const out = monthPace({ today: '2026-12-10', days: [...history.filter((d) => d.date < '2026-12-01'), ...days(10)], goals: noGoals });
    if (out.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(out.weekdayAdjusted).toBe(true);
  });

  it('keeps the exact weekday-shaped amounts (pinned before the projection was shared with the cash forecast)', () => {
    // 28 days of history, 12 Nov to 9 Dec 2026: 300 on the four Fridays, 100 on the other 24 days. Mean = 3600 / 28.
    // Friday factor = 300 / mean, any other day = 100 / mean.
    // Completed days, 1 to 9 Dec: 300 on Friday 4 Dec, 100 on the other eight = 1100, so the average is 122.222...
    // Days left, 11 to 31 Dec: three Fridays (11, 18, 25) and 18 other days = 122.222... x (3 x 2.3333... + 18 x 0.7777...) = 2566.666...
    // Today, 10 Dec, counts as it stands: 100. Month = 1200 + 2566.67 = 3766.67.
    const friday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() === 5;
    const history = Array.from({ length: 29 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 10, 12 + i)).toISOString().slice(0, 10);
      return { ...day(1), date, netRevenue: friday(date) ? 300 : 100, adSpend: friday(date) ? 33.33 : 11.11 };
    });
    const out = monthPace({ today: '2026-12-10', days: history, goals: noGoals });
    if (out.state !== 'PROJECTED') throw new Error('expected a projection');
    expect(out.sales).toEqual({ actual: 1200, projected: 3766.67 });
    // The same shape at 0.1111 of the size: 1200 x 0.1111 = 133.32, 2566.666... x 0.1111 = 285.156...
    expect(out.adSpend).toEqual({ actual: 133.32, projected: 418.48 });
  });
});
