import { describe, expect, it } from 'vitest';
import { createMonthTargetFindingSource, monthTargetDrafts, type MonthPaceRead } from '../../../src/modules/business-performance/month-target-findings.js';

const pace = (over: Record<string, unknown> = {}) =>
  ({
    state: 'PROJECTED', currency: 'EGP', month: '2026-11', today: '2026-11-11', daysInMonth: 30, daysElapsed: 11, daysLeft: 19, basis: 'Projection.', courier: { connected: false },
    sales: { actual: 10_000, projected: 29_000 }, adSpend: { actual: 2000, projected: 6000 }, contributionAfterAds: { actual: 1000, projected: 3000 },
    target: { status: 'BEHIND', gap: -11_000, target: 40_000 },
    ...over,
  }) as unknown as MonthPaceRead;

describe('month behind the sales target', () => {
  it('says what each remaining day has to bring, and counts the missing sales at what they would leave', () => {
    const [draft] = monthTargetDrafts(pace());
    expect(draft).toMatchObject({ ruleId: 'money_month_behind_target', severity: 'HIGH', evidence: { neededPerDay: 1578.95, expectedPerDay: 1000, daysLeft: 19 } });
    expect(draft!.suggestedAction).toContain('1,579 EGP a day for the 19 days left, against about 1,000 EGP a day');
    // 11,000 missing × 30% left before ads: sales are never shown as profit.
    expect(draft!.decision!.moneyAtStake).toMatchObject({ low: 3300, horizonDays: 19, state: 'KNOWN' });
  });

  it('keeps the amount Unknown while a cost is missing', () => {
    expect(monthTargetDrafts(pace({ contributionAfterAds: { actual: null, projected: null } }))[0]!.decision!.moneyAtStake).toMatchObject({ low: null, state: 'UNKNOWN' });
    // VAT on ads lowers what is left after them and not what a sale leaves before them.
    const worth = (over: object) => monthTargetDrafts(pace(over))[0]!.decision!.moneyAtStake.low;
    expect(worth({ contributionAfterAds: { actual: 720, projected: 2160 }, adVat: { actual: 280 } })).toBe(worth({}));
  });

  it('is silent without a target, on pace, too early, on the last day, and when the projection is Unknown', () => {
    for (const over of [{ target: null }, { target: { status: 'ON_PACE', gap: 0, target: 29_000 } }, { state: 'TOO_EARLY' }, { daysElapsed: 7 }, { daysLeft: 0 }, { sales: { actual: 10_000, projected: null } }]) expect(monthTargetDrafts(pace(over))).toEqual([]);
  });

  it('says with a courier that orders on their way are not in it yet', () => {
    expect(monthTargetDrafts(pace({ courier: { connected: true } }))[0]!.limitations.map((l) => l.code)).toContain('SALES_COUNT_ON_DELIVERY');
  });

  it('stays silent on a month too large to read, and lets any other failure through', async () => {
    const failing = (error: unknown) => createMonthTargetFindingSource({ read: () => Promise.reject(error) })('s1', new Date());
    await expect(failing(Object.assign(new Error('x'), { code: 'MONTH_PACE_TRUNCATED' }))).resolves.toEqual([]);
    await expect(failing(new Error('db'))).rejects.toThrow('db');
  });
});
