import { moneyRange, unknownMoney, type FindingDraftSource, type RecommendationDraft } from '../intelligence/index.js';
import { monthPaceService, type MonthPaceService } from './month-pace.service.js';

/** The sales target is judged after a full week, so one slow day at the start of a month raises nothing. */
export const MONTH_TARGET_MIN_FULL_DAYS = 7;

export type MonthPaceRead = Awaited<ReturnType<MonthPaceService['read']>>;
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

/**
 * Says while there is still time that the month is heading below the merchant's own sales target, and what each remaining day has
 * to bring. Pure: the pace of the Home card in, at most one draft out. No target, no projection or no days left means no draft.
 */
export function monthTargetDrafts(pace: MonthPaceRead): RecommendationDraft[] {
  if (pace.state !== 'PROJECTED' || !pace.target || pace.target.status !== 'BEHIND' || pace.sales.actual === null || pace.sales.projected === null) return [];
  const fullDays = pace.daysElapsed - 1;
  if (fullDays < MONTH_TARGET_MIN_FULL_DAYS || pace.daysLeft <= 0) return [];
  const { currency, daysLeft } = pace;
  const target = pace.target.target;
  const money = (value: number) => `${Math.round(value).toLocaleString('en-US')} ${currency}`;
  const missing = target - pace.sales.projected;
  const share = missing / target;
  const needed = (target - pace.sales.actual) / daysLeft;
  const expected = (pace.sales.projected - pace.sales.actual) / daysLeft;
  // Missing sales are not missing profit. What they are worth is what sales have left this month before ads.
  const parts = [pace.contributionAfterAds.actual, pace.adSpend.actual, pace.adVat ? pace.adVat.actual : 0];
  const before = parts.includes(null) ? null : parts.reduce<number>((sum, part) => sum + part!, 0);
  const kept = before !== null && pace.sales.actual > 0 ? before / pace.sales.actual : null;
  const worth = kept !== null && kept > 0 ? round(missing * kept) : null;
  return [
    {
      ruleId: 'money_month_behind_target',
      ruleVersion: '1',
      category: 'COMMERCE_HEALTH',
      entityType: 'STORE',
      entityId: null,
      externalEntityId: null,
      attributionPrecision: 'STORE',
      severity: share >= 0.2 ? 'HIGH' : share >= 0.1 ? 'MEDIUM' : 'LOW',
      title: 'This month is heading below your sales target',
      summary: `At the current pace the month ends at ${money(pace.sales.projected)}, ${Math.round(share * 100)}% under your target of ${money(target)}.`,
      suggestedAction: `Bring in ${money(needed)} a day for the ${daysLeft} days left, against about ${money(expected)} a day at the current pace. Start with the products that sell well and have stock, and the campaigns above break-even. If the target no longer fits, change it in the Brain.`,
      decision: {
        action: 'SCALE',
        // Its own target: one decision is kept per target, and this one must not be hidden by another decision about the whole store.
        target: { type: 'GOAL', id: 'monthlyRevenueTarget', name: 'Monthly sales target' },
        change: { metric: 'dailySales', from: round(expected), to: round(needed), percent: expected > 0 ? round(needed / expected - 1, 4) : null, unit: 'CURRENCY', currency },
        moneyAtStake:
          worth === null
            ? unknownMoney('The sales missing are known, but not what they would leave: a cost or a day of ad spend is missing.')
            : moneyRange({ low: worth, expected: worth, high: worth, currency, horizonDays: daysLeft, basis: `${money(missing)} of sales missing by the end of the month × the ${Math.round(kept! * 100)}% that sales left this month before ads.` }),
        because: [{ domain: 'MARGIN', summary: `The month is heading to ${money(pace.sales.projected)} against a target of ${money(target)}.`, evidenceKeys: ['salesSoFar', 'projectedSales', 'monthlySalesTarget', 'daysLeft'] }],
        reviewAfterDays: 7,
      },
      impactScore: Math.max(0, Math.min(1, share * 2)),
      confidenceScore: Math.min(0.9, 0.5 + fullDays / 50),
      urgencyScore: 0.6,
      evidenceQuality: 'MEDIUM',
      limitations: [
        { code: 'PROJECTION', message: pace.basis },
        ...(pace.courier.connected ? [{ code: 'SALES_COUNT_ON_DELIVERY', message: 'Sales count when the courier delivers, so orders on their way are not in it yet.' }] : []),
      ],
      observationStart: new Date(`${pace.month}-01T00:00:00.000Z`),
      observationEnd: new Date(`${pace.today}T23:59:59.999Z`),
      comparisonStart: null,
      comparisonEnd: null,
      evidence: { source: 'MONTH_PACE', currency, salesSoFar: round(pace.sales.actual), projectedSales: round(pace.sales.projected), monthlySalesTarget: target, neededPerDay: round(needed), expectedPerDay: round(expected), daysLeft },
    },
  ];
}

/** The target is the merchant's own (Brain, Goals). A month with too many orders to project in one read stays silent, like the Home card. */
export function createMonthTargetFindingSource(pace: Pick<MonthPaceService, 'read'> = monthPaceService): FindingDraftSource {
  return async (storeId) => {
    try {
      return monthTargetDrafts(await pace.read(storeId));
    } catch (error) {
      if ((error as { code?: string }).code === 'MONTH_PACE_TRUNCATED') return [];
      throw error;
    }
  };
}
export const monthTargetFindingSource = createMonthTargetFindingSource();
