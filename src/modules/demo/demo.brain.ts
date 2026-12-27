import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays } from '../../lib/store-dates.js';

/**
 * What the merchant told Metrico: targets, a sale that starts soon, a hero product and one rule, so the advice that uses them
 * can be looked at. The weekly and monthly report emails are on, to an address that cannot receive mail; demo mail is never sent.
 */
export async function seedDemoBrain(client: PrismaClient, input: { storeId: string; today: string; now: Date; id: (key: string) => string; averagePrice: number; heroProductId: string | null; scenario: 'courier' | 'no-courier' }) {
  const { storeId, today, now, id, averagePrice } = input;
  const sections = {
    GOALS: {
      targetMarginPercent: 20,
      // Above what the demo spends without a courier, below it with one, so both states can be seen.
      targetCostPerOrder: Math.max(1, Math.round(averagePrice * (input.scenario === 'courier' ? 0.33 : 0.9))),
      targetRoas: 3,
      // Out of reach without a courier, within reach with one. What the advice says also depends on the day of the month.
      monthlyRevenueTarget: Math.round((averagePrice * (input.scenario === 'courier' ? 100 : 260)) / 100) * 100, unfulfilledAfterHours: null, maxDailyAdSpend: null, minContributionMarginPercent: null, maxRefusalRatePercent: null, maxDailyAdSpendMeta: null, maxDailyAdSpendTiktok: null, maxDailyAdSpendGoogle: null, maxCampaignSpendSharePercent: null, minCashPosition: null, adFundsWarningDays: null,
    },
    SEASONALITY: { items: [{ id: id('brain-season'), name: 'Mid-season sale', startDate: addDateDays(today, 18), endDate: addDateDays(today, 25), expectedEffect: 'About twice the usual orders' }] },
    RULES: { items: [{ id: id('brain-rule'), text: 'Never discount the best seller by more than 15%.' }] },
    ...(input.heroProductId ? { PRODUCT_FACTS: { items: [{ id: id('brain-hero'), productId: input.heroProductId, hero: true, facts: 'Our best seller.' }] } } : {}),
  };
  await client.businessBrainSection.createMany({ data: Object.entries(sections).map(([section, value]) => ({ id: id(`brain:${section}`), storeId, section: section as keyof typeof sections, value, version: 1 })) });

  const schedules = [
    { key: 'weekly', reportType: 'WEEKLY_REVIEW', frequency: 'WEEKLY' as const, weekday: 7, dayOfMonth: null, days: 3 },
    { key: 'monthly', reportType: 'MONTHLY_REVIEW', frequency: 'MONTHLY' as const, weekday: null, dayOfMonth: 1, days: 12 },
  ];
  for (const { key, days, ...schedule } of schedules)
    await client.reportSchedule.create({
      data: { id: id(`report-email:${key}`), storeId, ...schedule, sendHour: 4, sendMinute: 0, format: 'EMAIL_LINK', nextSendAt: new Date(now.getTime() + days * 86_400_000), recipients: { create: [{ id: id(`report-email-to:${key}`), email: 'owner@example.com' }] } },
    });
}
