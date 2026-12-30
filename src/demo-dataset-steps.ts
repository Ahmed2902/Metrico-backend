import { addDateDays } from './lib/store-dates.js';
import { MonthClosingService, ProfitAndLossService } from './modules/business-performance/index.js';
import { courierReturnChargeService, expenseService, orderLineEconomicsService } from './modules/costs/index.js';
import { demoId } from './modules/demo/demo.fixture.js';
import { registerDemoDatasetStep } from './modules/demo/demo.service.js';
import { DEMO_ADVICE_DONE } from './modules/demo/demo.advice.js';
import { demoAdviceSubjects, demoReportSchedules, seedDemoReportSends, type DemoSend } from './modules/demo/demo.repository.js';
import { FindingOutcomeService, findingRegistry, findingsService, unknownMoney, type DecisionDraft } from './modules/intelligence/index.js';
import { FindingStatusService } from './modules/intelligence/findings/finding-status.service.js';
import { FindingOutcomeRepository } from './modules/intelligence/findings/outcome.repository.js';
import { FindingsRepository } from './modules/intelligence/findings/findings.repository.js';
import { nextSendAfter, periodFor } from './modules/report-schedules/index.js';
import { ReportLinkService } from './modules/report-links/index.js';
import { ReportService } from './modules/reports/index.js';
import { adsOutcomeMeasurer } from './modules/ads/index.js';
import { inventoryOutcomeMeasurer } from './modules/inventory/index.js';
import { seedDemoStoreRecords } from './demo-records.js';
import './finding-sources.js';

// The demo database has no worker, so a returned parcel's courier fee becomes its return-shipping cost here (AHM-266).
registerDemoDatasetStep(async () => {
  for (let pass = 0; pass < 50; pass++) if ((await courierReturnChargeService.sweep(500)) === 0) break;
});
// The demo database has no worker, so its per-line economics (behind every product profit) are built once when it is seeded.
registerDemoDatasetStep(async () => {
  for (let pass = 0; pass < 50; pass++) if ((await orderLineEconomicsService.sweep(500)) === 0) break;
});
// Advice that was followed earlier, so there is something to see under "did it work": a raise four weeks ago, a restock twelve days ago
// and one three days ago whose week is not over. The findings and the day they were marked done are made up; the results are not. The
// same check a real store gets reads the demo's own numbers before and after.
registerDemoDatasetStep(async ({ storeId, now }) => {
  const { campaign, restocked, waiting } = await demoAdviceSubjects(storeId);
  const findings = new FindingsRepository();
  const courierMode = await findingsService.courierMode(storeId);
  const past = [
    { ago: DEMO_ADVICE_DONE.raised, ruleId: 'ads_headroom_above_break_even', entityType: 'CAMPAIGN' as const, category: 'AD_EFFICIENCY' as const, subject: campaign, title: 'This campaign can take a bigger budget', summary: 'It earned well above its break-even in each of two weeks.', suggestedAction: 'Raise the budget in small steps and look again after a week.', action: 'SCALE' as const },
    { ago: DEMO_ADVICE_DONE.restocked, ruleId: 'inventory_stockout_before_restock', entityType: 'VARIANT' as const, category: 'INVENTORY_RISK' as const, subject: restocked, title: 'Stock will run out before a new order could arrive', summary: 'The stock would not have lasted until a new order arrived.', suggestedAction: 'Order now.', action: 'RESTOCK' as const },
    { ago: DEMO_ADVICE_DONE.waiting, ruleId: 'inventory_reorder_now', entityType: 'VARIANT' as const, category: 'INVENTORY_RISK' as const, subject: waiting, title: 'Time to reorder', summary: 'The stock reached the point where a new order is due.', suggestedAction: 'Order now.', action: 'RESTOCK' as const },
  ];
  for (const advice of past) {
    if (!advice.subject) continue;
    const doneAt = new Date(now.getTime() - advice.ago * 86_400_000);
    const seenFrom = new Date(doneAt.getTime() - 14 * 86_400_000);
    const decision: DecisionDraft = { action: advice.action, moneyAtStake: unknownMoney('The amount was not kept.'), reviewAfterDays: 7 };
    const finding = findingRegistry.toFinding({
      ruleId: advice.ruleId, ruleVersion: '1', category: advice.category, severity: 'MEDIUM', entityType: advice.entityType, entityId: advice.subject.id, externalEntityId: null, entityName: advice.subject.name,
      title: advice.title, summary: advice.summary, suggestedAction: advice.suggestedAction, impactScore: 0.5, confidenceScore: 0.8, urgencyScore: 0.5, evidenceQuality: 'HIGH', attributionPrecision: 'SHOPIFY_COMMERCE', limitations: [],
      observationStart: seenFrom, observationEnd: doneAt, comparisonStart: null, comparisonEnd: null, evidence: {}, decision,
    }, { storeId, now: doneAt, courierMode });
    if (!finding) continue;
    await findings.sync(storeId, [finding], doneAt);
    const outcomes = new FindingOutcomeService(new FindingOutcomeRepository(), () => doneAt).registerMeasurer(adsOutcomeMeasurer).registerMeasurer(inventoryOutcomeMeasurer);
    await new FindingStatusService(findings, () => doneAt, outcomes).change(storeId, finding.id, { status: 'DONE' }, null);
  }
  await new FindingOutcomeService(new FindingOutcomeRepository(), () => now).registerMeasurer(adsOutcomeMeasurer).registerMeasurer(inventoryOutcomeMeasurer).processDue();
});
// Findings are normally generated by the worker. The demo has none, so the same sources run once over the seeded data (AHM-256).
registerDemoDatasetStep(async ({ storeId, now }) => {
  await findingsService.generateOnce(storeId, now);
});
// The last month that is over was closed, opened again for a bill that came late, and closed once more. One more bill came after that,
// so it also has something that changed. Earlier months are open, with their checklist (AHM-330). The same services a merchant uses.
registerDemoDatasetStep(async ({ storeId, now }) => {
  const statement = new ProfitAndLossService(undefined, undefined, undefined, undefined, undefined, undefined, () => now);
  const { currentMonth, firstMonth } = await statement.range(storeId);
  const lastDay = addDateDays(`${currentMonth}-01`, -1);
  const month = lastDay.slice(0, 7);
  if (month < firstMonth) return;
  // On the first days of this month, and never later than now.
  const at = (day: number) => new Date(Math.min(now.getTime(), Date.parse(`${addDateDays(lastDay, day)}T15:00:00Z`)));
  const owner = demoId('demo-owner');
  const { items } = await expenseService.list(storeId, { page: 1, limit: 100 });
  const bill = async (name: string, sameGroupAs: string, share: number, startDate: string) => {
    const like = items.find((expense) => expense.name === sameGroupAs)!;
    await expenseService.create(storeId, owner, {
      name, kind: 'EXPENSE', amount: Math.max(1, Math.round(like.amount * share)), groupId: like.groupId, departmentId: null, paidTo: null, notes: null,
      repeat: 'ONCE', payDay: null, coversMonth: 'SAME', startDate, endDate: null, trackPayments: false,
    });
  };
  const closing = (day: number) => new MonthClosingService(statement, undefined, undefined, () => at(day));
  const close = async (day: number) => {
    const service = closing(day);
    const { fingerprint } = await service.read(storeId, { month });
    await service.close(storeId, owner, { month, fingerprint: fingerprint!, acceptMissing: true });
  };
  await close(2);
  await closing(3).reopen(storeId, owner, { month, reason: 'The bill for extra packing help came late' });
  await bill('Extra packing help', 'Packing team', 0.25, lastDay);
  await close(4);
  await bill('Water bill', 'Electricity', 0.5, lastDay);
});
// Saved reports, as if the store had been used for a few weeks: what the schedules sent, what the owner made, one corrected, and links
// that are open, over and switched off. Made by the same services over the demo's own numbers, so a report agrees with the pages.
registerDemoDatasetStep(async ({ storeId, now }) => {
  const owner = demoId('demo-owner');
  const DAY = 86_400_000;
  const reviews = await demoReportSchedules(storeId);
  const timeZone = reviews[0]!.store.ianaTimezone;
  const daily = { id: demoId(`${storeId}:report-email:daily`), reportType: 'MONEY_SUMMARY', frequency: 'DAILY' as const, weekday: null, dayOfMonth: null, sendHour: 8, sendMinute: 0 };
  const paused = { id: demoId(`${storeId}:report-email:paused`), reportType: 'DELIVERY_SUMMARY', frequency: 'WEEKLY' as const, weekday: 1, dayOfMonth: null, sendHour: 9, sendMinute: 0 };
  const ads = { id: demoId(`${storeId}:report-email:ads`), reportType: 'ADS_REPORT', frequency: 'WEEKLY' as const, weekday: 7, dayOfMonth: null, sendHour: 9, sendMinute: 0 };
  /** The sends that are behind us, oldest first. */
  const past = (timing: Parameters<typeof nextSendAfter>[0], days: number, count: number) => {
    const out: Date[] = [];
    for (let at = nextSendAfter(timing, timeZone, new Date(now.getTime() - days * DAY)); at <= now; at = nextSendAfter(timing, timeZone, at)) out.push(at);
    return out.slice(-count);
  };
  const make = async (type: string, period: { from: string; to: string }, at: Date, userId: string | null = null) => new ReportService(undefined, () => at).create(storeId, userId, { type, ...period });
  const sends: DemoSend[] = [];
  const send = async (schedule: typeof daily | typeof paused | typeof ads | (typeof reviews)[number], at: Date, failed = false) => {
    const period = periodFor(schedule.frequency, at, timeZone);
    const report = await make(schedule.reportType, period, at);
    sends.push({ scheduleId: schedule.id, dueAt: at, reportId: report.id, period, ...(failed ? { result: 'FAILED' as const, error: 'EMAIL_DELIVERY_FAILED: Email delivery failed' } : { result: report.completeness === 'PARTIAL' ? ('SENT_PARTIAL' as const) : ('SENT' as const) }) });
    return report;
  };
  const weekly = reviews.find((s) => s.frequency === 'WEEKLY')!, monthly = reviews.find((s) => s.frequency === 'MONTHLY')!;
  // Few on purpose: every report adds up to a second to filling the demo.
  const week = past(weekly, 14, 1)[0]!;
  const lastMonth = past(monthly, 40, 1)[0]!;
  await send(monthly, lastMonth);
  const weekReport = await send(weekly, week);
  for (const [i, at] of past(daily, 4, 2).entries()) await send(daily, at, i === 0);
  await send(ads, past(ads, 14, 1)[0]!);
  const deliverySends = [];
  for (const at of past(paused, 21, 2)) deliverySends.push({ at, report: await send(paused, at) });
  const older = deliverySends[0]!;
  // Made by hand: the statement of the closed month, and a week that was corrected after a cost changed.
  const later = (at: Date, hours: number) => new Date(Math.min(now.getTime(), at.getTime() + hours * 3_600_000));
  await make('PROFIT_AND_LOSS', periodFor('MONTHLY', lastMonth, timeZone), later(lastMonth, 110), owner);
  await make('PRODUCT_REPORT', periodFor('WEEKLY', week, timeZone), later(week, 6), owner);
  await make('CUSTOMER_REPORT', periodFor('MONTHLY', lastMonth, timeZone), later(lastMonth, 7), owner);
  // These two read the stock and the open bills of the moment, so they are made now.
  await make('STOCK_REPORT', periodFor('WEEKLY', now, timeZone), now, owner);
  await make('MONTH_END_PACK', periodFor('MONTHLY', now, timeZone), now, owner);
  const first = await make('WEEKLY_BUSINESS_REVIEW', periodFor('WEEKLY', week, timeZone), later(week, 5), owner);
  await new ReportService(undefined, () => later(week, 26)).correct(storeId, owner, first.id, 'The cost of a product was corrected');

  const linksAt = (at: Date) => new ReportLinkService(undefined, () => at);
  const share = async (reportId: string, at: Date, expiresInDays: number, views: number) => {
    const link = await linksAt(at).create(storeId, owner, { reportId, expiresInDays });
    for (let i = 1; i <= views; i++) await linksAt(later(at, i * 5)).publicRead(link.token, i % 3 === 0 ? 'AE' : 'EG');
    return { link, at };
  };
  const hoursAfter = (at: Date, hours: number) => new Date(at.getTime() + hours * 3_600_000);
  await share(weekReport.id, later(week, 1), 30, 4);
  // The older report is always more than a week old, so what happened to its links is behind us on any day of the month.
  const over = await share(older.report.id, hoursAfter(older.at, 1), 5, 2);
  // Opened once more after its time: refused, and the owner can see that it happened.
  await linksAt(hoursAfter(older.at, 6 * 24)).publicRead(over.link.token, 'EG').catch(() => undefined);
  const off = await share(older.report.id, hoursAfter(older.at, 30), 30, 1);
  await linksAt(hoursAfter(off.at, 20)).revoke(storeId, owner, off.link.id);

  await seedDemoReportSends(storeId, {
    sends,
    next: Object.fromEntries([...reviews, daily, ads, paused].map((s) => [s.id, nextSendAfter(s, timeZone, now)])),
    schedules: [
      { id: daily.id, reportType: daily.reportType, frequency: daily.frequency, weekday: null, sendHour: daily.sendHour, enabled: true, recipients: [{ email: 'accountant@example.com', unsubscribedAt: null }, { email: 'partner@example.com', unsubscribedAt: new Date(now.getTime() - 5 * DAY) }] },
      { id: ads.id, reportType: ads.reportType, frequency: ads.frequency, weekday: ads.weekday, sendHour: ads.sendHour, enabled: true, recipients: [{ email: 'marketing@example.com', unsubscribedAt: null }] },
      { id: paused.id, reportType: paused.reportType, frequency: paused.frequency, weekday: paused.weekday, sendHour: paused.sendHour, enabled: false, recipients: [{ email: 'warehouse@example.com', unsubscribedAt: null }] },
    ],
  });
});
// Memory, the history of changes and the alerts that went out. After the reports, whose links are in the history.
registerDemoDatasetStep(seedDemoStoreRecords);
