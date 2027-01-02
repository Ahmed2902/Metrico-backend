import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import '../../../src/demo-dataset-steps.js';
import { errorHandler } from '../../../src/middleware/error-handler.js';
import { demoContext } from '../../../src/lib/data-mode.js';
import { STRIDE_PLAN_CATALOG } from '../../../src/modules/billing/billing.catalog.js';
import { billingService } from '../../../src/modules/billing/billing.service.js';
import { callAdvisorTool } from '../../../src/modules/mcp/tools/advisor-mcp-tools.js';
import { inventoryRouter } from '../../../src/modules/inventory/inventory.routes.js';
import { advisorFeedRouter } from '../../../src/modules/business-knowledge/index.js';
import { advisorFeedService, feedQuerySchema as advisorFeedQuerySchema } from '../../../src/modules/business-knowledge/advisor-feed.service.js';
import { prisma } from '../../../src/lib/prisma.js';
import { addDateDays, storeDate } from '../../../src/lib/store-dates.js';
import { produceReview } from '../../../src/modules/reports/review-producer.js';
import type { ReviewMetric, ReviewProfit } from '../../../src/modules/reports/review-section.js';
import { brainRouter } from '../../../src/modules/business-knowledge/brain.routes.js';
import { creativesRouter } from '../../../src/modules/creatives/creatives.routes.js';
import { deliveryHealthRouter } from '../../../src/modules/delivery-health/delivery-health.routes.js';
import { brainCoverageRouter } from '../../../src/modules/inventory/brain-coverage.routes.js';
import { storefrontRouter } from '../../../src/modules/storefront/storefront.routes.js';
import { dataQualityRouter } from '../../../src/modules/data-quality/index.js';
import { exportRouter } from '../../../src/modules/exports/index.js';
import { reportLinkRouter } from '../../../src/modules/report-links/index.js';
import { reportScheduleRouter, reportScheduleService } from '../../../src/modules/report-schedules/index.js';
import { reportRouter } from '../../../src/modules/reports/index.js';
import { rejectDemoMutations } from '../../../src/modules/demo/demo.middleware.js';
import { demoId } from '../../../src/modules/demo/demo.fixture.js';
import * as demoService from '../../../src/modules/demo/demo.service.js';
import type { DemoScenario } from '../../../src/modules/demo/demo.courier.js';
import { adFundsService, adsService, breakEvenService, loadCampaignDecisionInputs } from '../../../src/modules/ads/index.js';
import { stockLossService } from '../../../src/modules/costs/index.js';
import { costsAndExpensesQuerySchema, costsAndExpensesService } from '../../../src/modules/business-performance/costs-and-expenses.service.js';
import { moneyQuerySchema, moneyService, monthPaceService } from '../../../src/modules/business-performance/index.js';
import { findingsService } from '../../../src/modules/intelligence/index.js';
import { storefrontService } from '../../../src/modules/storefront/index.js';
import { productLeaderboardService } from '../../../src/modules/analytics/index.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';

// The demo store tells one story on purpose (docs/DEMO_DATA_MODE.md). This boots it and checks that each part of the story
// produces the decision it was built for, so a change to a rule or to the fixture cannot quietly break the demo.
const storeId = demoId('decision-store');
const now = new Date();
const SCENARIOS: DemoScenario[] = ['no-courier', 'courier'];
const datasets = {} as Record<DemoScenario, Awaited<ReturnType<typeof demoService.createDemoDataset>>>;

const mockBilling = () => {
  // Billing always reads the merchant's real subscription; the test store has none.
  const billing = { effectivePlan: 'PRO', accessActive: true, entitlements: STRIDE_PLAN_CATALOG.PRO, essentialsAdProvider: 'TIKTOK' };
  vi.spyOn(billingService, 'requireActive').mockResolvedValue(billing as never);
  vi.spyOn(billingService, 'requireAdProviderReadOnly').mockResolvedValue(billing as never);
};
beforeEach(mockBilling);

beforeAll(async () => {
  mockBilling();
  for (const scenario of SCENARIOS)
    datasets[scenario] = await demoService.createDemoDataset(
      {
        store: { id: storeId, name: 'Decision Store', shopifyShopId: '456', myshopifyDomain: 'metrico-decisions.myshopify.com', currencyCode: 'USD', ianaTimezone: 'Africa/Cairo' },
        products: Array.from({ length: 5 }, (_, i) => ({
          id: demoId(`decision-product:${i}`),
          shopifyProductId: `gid://shopify/Product/${500 + i}`,
          title: `Product ${i + 1}`,
          handle: `product-${i}`,
          variants: [{ id: demoId(`decision-variant:${i}`), shopifyVariantId: `gid://shopify/ProductVariant/${600 + i}`, title: 'Default', price: 49 + i * 10, sku: `D-${i}` }],
        })),
      },
      now,
      scenario,
    );
}, 300_000);
afterAll(async () => {
  for (const scenario of SCENARIOS) await datasets[scenario]?.close();
});

const inDemo = <T>(scenario: DemoScenario, work: () => Promise<T>) => demoContext.run({ client: datasets[scenario].client }, work);
type Stored = Awaited<ReturnType<typeof findingsService.list>>[number];
const active = (scenario: DemoScenario) => inDemo(scenario, () => findingsService.list(storeId, { status: 'ACTIVE' }));
const decisionFor = (findings: Stored[], ruleId: string, targetName: string) =>
  findings.find((f) => f.ruleId === ruleId && f.decision?.target?.name === targetName);

describe.each(SCENARIOS)('the %s demo store tells the decision story', (scenario) => {
  it('judges a campaign of an ad account in another currency in the store currency', async () => {
    const loaded = (await inDemo(scenario, () => loadCampaignDecisionInputs(storeId, now)))!;
    const abroad = loaded.inputs.find((input) => input.name === 'Brand views, abroad')!;
    const range = { from: abroad.current.from, to: abroad.current.to };
    const [rows, money] = await inDemo(scenario, async () => [
      await prisma.advertisingDailyMetric.findMany({ where: { level: 'CAMPAIGN', campaignId: abroad.id, date: { gte: new Date(range.from), lte: new Date(range.to) } } }),
      await moneyService.read(storeId, moneyQuerySchema.parse({ ...range, groupBy: 'day', compare: 'false' })),
    ] as const);
    const inAccountCurrency = rows.reduce((sum, row) => sum + Number(row.spend), 0);
    expect(rows[0]!.currency).toBe('EUR');
    expect(abroad.currency).toBe(money.currency);
    expect(abroad.current.spend / inAccountCurrency).toBeGreaterThan(1.1);
    expect(abroad.budget.amount).toBeNull();
    // Every campaign together is what Money says was spent in these days.
    expect(loaded.inputs.reduce((sum, input) => sum + input.current.spend, 0)).toBeCloseTo(money.total.adSpend.amount!, 0);
  });

  it('warns that the ad account is about to run out of balance (AHM-298)', async () => {
    const funds = await inDemo(scenario, () => adFundsService.read(storeId, now));
    const account = (provider: string) => funds.accounts.find((a) => a.provider === provider)!;
    // One per platform, and the account abroad.
    expect(funds.accounts).toHaveLength(4);
    expect(account('TIKTOK')).toMatchObject({ status: 'LOW', limitedBy: 'BALANCE' });
    expect(account('TIKTOK').daysLeft).toBeGreaterThan(1);
    expect(account('TIKTOK').daysLeft).toBeLessThan(2);
    expect(account('META')).toMatchObject({ status: 'OK', limitedBy: 'SPEND_CAP' });
    // Google does not say what is left, so it stays Unknown with the reason.
    expect(account('GOOGLE_ADS')).toMatchObject({ status: 'UNKNOWN', remaining: null, reason: expect.stringContaining('not read yet') });
    expect((await active(scenario)).find((f) => f.ruleId === 'ads_account_funds_low')).toBeDefined();
  });

  it('tells a connected AI the profit Money shows, over the same days', async () => {
    const brief = (await inDemo(scenario, () => callAdvisorTool(storeId, 'metrico_get_daily_brief', { days: 7 }))) as Record<string, any>;
    const money = await inDemo(scenario, () => moneyService.read(storeId, { ...brief.headline.data.period, days: 7, groupBy: 'month', compare: false }));
    expect(money.total.netProfit.state).toBe('KNOWN');
    expect(brief.headline).toMatchObject({ available: true, data: { salesCountedOn: scenario === 'courier' ? 'DELIVERY' : 'ORDER', contributionAfterAds: { value: expect.closeTo(money.total.contributionAfterAds.amount!, 2) }, netProfit: { value: expect.closeTo(money.total.netProfit.amount!, 2) } } });
  });

  it('lists everything the store pays for, and it adds up to the costs in the profit of the month', async () => {
    const thisMonth = storeDate(now, 'Africa/Cairo').slice(0, 7);
    const lastMonth = addDateDays(`${thisMonth}-01`, -1).slice(0, 7);
    const read = (query: object) => inDemo(scenario, () => costsAndExpensesService.read(storeId, costsAndExpensesQuerySchema.parse({ limit: 100, ...query })));
    const seen: Awaited<ReturnType<typeof read>>['items'] = [];
    const warnings = new Set<string>();
    for (const month of [lastMonth, thisMonth]) {
      const costs = await read({ month });
      const { total } = await inDemo(scenario, () => moneyService.read(storeId, moneyQuerySchema.parse({ from: costs.range!.from, to: costs.range!.to, groupBy: 'month', compare: 'false' })));
      const lines = [total.costs.cogs, total.costs.shippingCost, total.costs.paymentFees, total.costs.returnLoss, total.costs.otherCosts, total.adSpend, ...(total.adVat ? [total.adVat] : []), total.fixedCosts, total.oneOffExpenses];
      expect(costs.totals.inProfit.knownAmount).toBeCloseTo(lines.reduce((sum, line) => sum + line.knownAmount, 0), 2);
      expect(costs.totals.byKind.reduce((sum, k) => sum + k.inProfit.knownAmount, 0)).toBeCloseTo(costs.totals.inProfit.knownAmount, 2);
      expect(costs.totals.bills.paid + costs.totals.bills.stillToPay).toBeCloseTo(costs.totals.bills.total!, 2);
      seen.push(...costs.items);
      for (const w of costs.warnings) warnings.add(w.key);
    }
    expect([...warnings]).toEqual([scenario === 'courier' ? 'PACKAGING_COUNTED_TWICE' : 'PACKAGING_NOT_IN_PROFIT']);
    const losses = await inDemo(scenario, () => stockLossService.list(storeId, { days: 30 }));
    expect(losses.losses.map((l) => l.title).join()).not.toContain('Default');
    expect(losses.losses.map((l) => [l.units, l.reason, l.costTyped])).toEqual([[2, 'DAMAGED', false], [1, 'LOST', true]]);
    expect(seen.filter((r) => r.kind === 'STOCK_LOSS').reduce((sum, r) => sum + r.inProfit.amount!, 0)).toBeCloseTo(losses.total, 2);
    const next = await read({ month: addDateDays(`${thisMonth}-01`, 32).slice(0, 7) });
    expect(next).toMatchObject({ range: null, totals: { inProfit: { amount: 0 } } });
    seen.push(...next.items);
    // Every kind of thing a merchant pays for is there to look at.
    expect(new Set(seen.map((r) => r.kind))).toEqual(new Set(['STOCK', 'SALARY', 'RENT', 'UTILITIES', 'SOFTWARE', 'MARKETING', 'NOT_A_COST', 'PRODUCT_COST', 'ADS', 'SHIPPING', 'PAYMENT_FEES', 'STOCK_LOSS', ...(scenario === 'courier' ? ['RETURNS', 'ORDER_COSTS', 'OTHER'] : [])]));
    expect(seen.find((r) => r.name === '60 × Striped jeans')).toMatchObject({ kind: 'STOCK', repeat: 'ONCE', details: expect.stringContaining('20 of each size'), paidTo: 'Cairo Denim', inProfit: { amount: 0 }, month: { stillToPay: 0 }, stock: { units: 60, status: 'RECEIVED' } });
    // Stock of a product of the shop that arrived: one order sets what a unit costs, one still waits for its price (docs/COST_MODEL.md).
    const fromGiza = seen.filter((r) => r.paidTo === 'Giza Trading').map((r) => r.stock!);
    const priced = fromGiza.find((s) => s.setsProductCost)!;
    expect(priced.lines[0]!.landedUnitCost).toBeCloseTo((priced.lines[0]!.lineCost! + priced.freightAmount! + priced.customsAmount!) / priced.units, 4);
    expect(fromGiza.find((s) => !s.setsProductCost)).toMatchObject({ status: 'RECEIVED', customsAmount: null, lines: [{ unitCost: null, landedUnitCost: null }] });
    const statuses = new Set(seen.flatMap((r) => r.payments.map((p) => p.status)));
    for (const status of ['PAID', 'LATE', 'PLANNED'] as const) expect(statuses).toContain(status);
    expect(seen.some((r) => r.vat !== null && r.vat.amount !== null)).toBe(true);
    const repeating = await read({ repeats: 'repeating', kind: 'SALARY,RENT' });
    expect(repeating.items.every((r) => ['SALARY', 'RENT'].includes(r.kind) && r.repeat !== 'ONCE')).toBe(true);
    // The totals are of the whole month, whatever is filtered.
    expect(repeating.totals.rows).toBeGreaterThan(repeating.pagination.total);
  });

  it('says what the open advice is worth over thirty days, once each, and how earlier advice turned out', async () => {
    const feed = await inDemo(scenario, () => advisorFeedService.feed(storeId, advisorFeedQuerySchema.parse({ status: 'OPEN', pageSize: 50 })));
    const items = feed.items as Array<{ ruleId: string; impact: { amount: number | null; kind: string | null } }>;
    const summary = feed.impactSummary!;
    const plainSum = items.reduce((sum, i) => sum + (i.impact?.amount ?? 0), 0);
    const reasons = new Set(summary.notCounted.map((r) => r.reason));
    for (const reason of ['SAME_MONEY', 'TARGET_GAP', 'CASH', 'NO_AMOUNT'] as const) expect(reasons).toContain(reason);
    // The slow stock and the gap to the target are far larger than what acting on the advice brings back.
    expect(summary.expected!).toBeLessThan(plainSum / 2);
    expect(summary.low!).toBeLessThan(summary.expected!);
    expect(summary.byArea.reduce((sum, a) => sum + a.expected, 0)).toBeCloseTo(summary.expected!, 0);

    // One that worked, one that did not and one still waiting, each measured on the demo's own orders, ads and stock.
    expect(feed.trackRecord).toEqual({ done: 3, waiting: 1, worked: 1, didNotWork: 1, unclear: 0 });
    const all = await inDemo(scenario, () => advisorFeedService.feed(storeId, advisorFeedQuerySchema.parse({ status: 'ALL', pageSize: 50 })));
    const outcomes = (all.items as Array<{ ruleId: string; outcome?: { verdict: string; summary: string | null } | null }>).filter((i) => i.outcome);
    expect(Object.fromEntries(outcomes.map((i) => [i.ruleId, i.outcome!.verdict]))).toEqual({ ads_headroom_above_break_even: 'DID_NOT_WORK', inventory_stockout_before_restock: 'WORKED', inventory_reorder_now: 'PENDING' });
  });

  it('uses what the merchant typed: the hero product, the season ahead, the target cost per order and the report email', async () => {
    const feed = await inDemo(scenario, () => advisorFeedService.feed(storeId, advisorFeedQuerySchema.parse({ status: 'ALL', pageSize: 50 })));
    const items = feed.items as Array<{ ruleId: string; rank: { reasons: Array<{ code: string }> }; confidence: { limitations: Array<{ code: string }> } }>;
    expect(items.some((i) => i.rank?.reasons.some((r) => r.code === 'HERO_PRODUCT'))).toBe(true);
    expect(items.some((i) => i.confidence?.limitations.some((l) => l.code === 'SEASON_AHEAD'))).toBe(true);
    expect(items.map((i) => i.ruleId)).toContain('inventory_reorder_now');
    expect(items.some((i) => i.ruleId === 'money_cost_per_order_above_target')).toBe(scenario === 'courier');
    expect(await inDemo(scenario, () => reportScheduleService.emails(storeId))).toMatchObject({ emails: ['owner@example.com'], weekly: { on: true }, monthly: { on: true } });
  });

  it('says what moved net profit, writes money one way and names the campaigns to start with', async () => {
    const money = await inDemo(scenario, () => moneyService.read(storeId, moneyQuerySchema.parse({ days: 30, groupBy: 'month', compare: 'true' })));
    const why = money.comparison!.why;
    expect([money.total.netProfit.state, money.comparison!.total.netProfit.state]).toEqual(['KNOWN', 'KNOWN']);
    // A healthy store: about 12% of sales is left, with one campaign and one product that lose money.
    const margin = money.total.netProfit.amount! / money.total.revenue.netRevenue.amount!;
    expect(margin).toBeGreaterThan(0.08);
    expect(margin).toBeLessThan(0.18);
    expect(why[0]).toMatch(/^Net profit (rose|fell) by [\d,]+ USD against the period before\.$/);
    // The gift box, sold ten weeks ago, has no cost, so over 90 days profit is Unknown and says so.
    const long = await inDemo(scenario, () => moneyService.read(storeId, moneyQuerySchema.parse({ days: 90, groupBy: 'month', compare: 'false' })));
    expect(long.total.netProfit.amount).toBeNull();
    expect(why.length).toBeGreaterThan(1);
    const found = await active(scenario);
    const words = found.flatMap((f) => [f.title, f.why, f.suggestion ?? '', f.decision?.moneyAtStake.basis ?? '', ...(f.decision?.because ?? []).map((b) => b.summary)]);
    expect(words.filter((text) => /(?<![\d,.])\d{4,}(\.\d+)? [A-Z]{3}\b/.test(text))).toEqual([]);
    if (scenario === 'courier') expect(found.find((f) => f.ruleId === 'money_cost_per_order_above_target')!.suggestion).toMatch(/Start with ".+" \(Meta reports no sales from [\d,]+ USD\) and ".+" \(Meta reports 0\.8\d back for each 1 spent/);
  });

  it('says which product loses money, which is refunded most, which stopped selling and which two sell together', async () => {
    const found = await active(scenario);
    const one = (ruleId: string) => found.filter((f) => f.ruleId === ruleId).map((f) => f.subject?.name);
    expect(one('product_sold_at_loss')).toEqual(['Demo · Clearance mug']);
    expect(one('product_refunds_high')).toEqual(['Demo · Slim-fit shirt']);
    expect(one('product_stopped_selling')).toEqual(['Product 5']);
    expect(one('product_bought_together')).toEqual(['Demo · Desk lamp']);
    expect(one('inventory_sold_out')).toEqual(['Demo · Travel bottle']);
    const soldOut = found.find((f) => f.ruleId === 'inventory_sold_out')!;
    expect(soldOut.suggestion).toMatch(/^Order \d+ units of Demo · Travel bottle today\./);
    expect(soldOut.decision!.moneyAtStake.expected).toBeGreaterThan(0);
    expect(found.find((f) => f.ruleId === 'product_bought_together')!.why).toMatch(/^12 of the 20 orders with Demo · Desk lamp in the last 90 days also had Demo · Spare bulbs/);
  });

  it('warns about the sales target exactly when the Home card says the month is behind', async () => {
    const pace = await inDemo(scenario, () => monthPaceService.read(storeId));
    expect(pace.state === 'PROJECTED' ? pace.target : 'early').not.toBeNull();
    const due = pace.state === 'PROJECTED' && pace.target?.status === 'BEHIND' && pace.daysElapsed > 7 && pace.daysLeft > 0;
    expect((await active(scenario)).some((f) => f.ruleId === 'money_month_behind_target')).toBe(due);
  });

  it('the monthly review says what to do next, and its profit is the one on the Money page', async () => {
    const today = storeDate(now, 'Africa/Cairo');
    const to = addDateDays(`${today.slice(0, 7)}-01`, -1);
    const from = `${to.slice(0, 7)}-01`;
    const [review, page] = await inDemo(scenario, () => Promise.all([
      produceReview(storeId, { from, to, days: Number(to.slice(8)) }),
      moneyService.read(storeId, { from, to, days: 30, groupBy: 'month', compare: false }),
    ]));
    const profit = review.profit as ReviewProfit;
    expect(profit.netProfit.value).toBeCloseTo(page.total.netProfit.amount!, 2);
    const [sales, ...rest] = profit.lines;
    if (profit.lines.every((l) => l.value !== null)) {
      const sum = rest.reduce((left, l) => (l.label.startsWith('Less') ? left - l.value! : left + l.value!), sales!.value!);
      expect(sum).toBeCloseTo(profit.netProfit.value!, 1);
    }
    expect(profit.notes.length > 0).toBe(scenario === 'courier');
    expect(review.actions).toHaveLength(3);
    expect(JSON.stringify(review.actions)).not.toMatch(/[^\d.,]1 (unit|day)s\b/);
    const saved = await datasets[scenario].client.reportSnapshot.count();
    const email = await inDemo(scenario, () => reportScheduleService.previewEmail(storeId, 'monthly'));
    expect(email).toMatchObject({ report: 'monthly', period: { from, to } });
    expect(email.text).toContain('What to do next');
    expect(email.text).toContain('What you kept');
    // The month before is only partly in the demo's 60 days: said, and never shown as a jump of 1,300%.
    if (!review.comparison.complete) {
      expect(review.why).toEqual([review.comparison.note]);
      expect((review.headline as ReviewMetric[]).every((m) => m.changePct === null)).toBe(true);
      expect(email.text).toContain('Nothing is compared with the month before.');
      expect(email.text).not.toMatch(/no comparison|, compared with|[+-]\d+(\.\d+)?%/);
    }
    if (scenario === 'courier') expect(email.text).toMatch(/Of \d+ orders with a final result, \d+ \(\d+%\) were delivered and kept, \d+ \(\d+%\) came back undelivered/);
    expect(await inDemo(scenario, () => datasets[scenario].client.reportSnapshot.count())).toBe(saved);
  });

  it('the weekly review says how every number moved, in the review and in the email', async () => {
    const email = await inDemo(scenario, () => reportScheduleService.previewEmail(storeId, 'weekly'));
    const review = await inDemo(scenario, () => produceReview(storeId, { ...email.period, days: 7 }));
    expect(review.comparison).toEqual({ from: addDateDays(email.period.from, -7), to: addDateDays(email.period.from, -1), complete: true, note: null });
    const headline = review.headline as ReviewMetric[];
    const moved = headline.filter((m) => m.value !== null && m.previous);
    expect(moved.map((m) => m.key)).toEqual(expect.arrayContaining(['revenue', 'orders', 'adSpend']));
    for (const m of moved) expect(m.changePct, m.key).toBeCloseTo(((m.value! - m.previous!) / m.previous!) * 100, 0);
    expect(headline.every((m) => m.goodWhen !== 'NONE')).toBe(true);
    expect(email.text).toContain(', compared with the week before');
    expect(email.text).toMatch(/Orders: \d+ \([+-]?[\d.]+%\)/);
    expect(review.why.join(' ')).toMatch(/^Sales (rose|fell) /);
  });

  it('raises the price cut after which the second product makes less profit, and not the rise that went well', async () => {
    const findings = await active(scenario);
    const raised = findings.filter((f) => f.ruleId === 'price_change_worse');
    expect(raised.map((f) => f.subject)).toEqual([expect.objectContaining({ type: 'VARIANT', id: demoId('decision-variant:1') })]);
    expect(raised[0]!.suggestion).toMatch(/^Consider setting Product 2 · Default back from USD 59\.00 to USD 79\.65\. It makes USD \d+\.\d{2} less profit a day since the change\.$/);
    // One decision per variant: Product 2 is also about to run out, so the reorder keeps the decision and names this one.
    const restock = findings.find((f) => f.decision?.action === 'RESTOCK' && f.decision.target.id === demoId('decision-variant:1'));
    expect(restock?.decision?.alsoConsidered.map((a) => a.ruleId)).toContain('price_change_worse');
  });

  it('cuts the campaign that is below break-even, and only that way', async () => {
    const findings = await active(scenario);
    const cut = decisionFor(findings, 'ads_below_break_even', 'Retargeting, past visitors');
    expect(cut?.decision?.action).toBe('CUT');
    expect(cut?.decision?.moneyAtStake?.state).not.toBe('UNKNOWN');
  });

  it('holds the campaign with headroom until its thin stock is reordered, instead of scaling it into an empty shelf (AHM-258)', async () => {
    const findings = await active(scenario);
    const hold = decisionFor(findings, 'stock_ads_scale_blocked', 'Prospecting, best sellers');
    expect(hold?.decision?.action).toBe('HOLD');
    expect(hold?.decision?.change?.metric).toBe('Units to order');
    expect(hold?.decision?.because.map((b) => b.domain)).toEqual(expect.arrayContaining(['STOCK', 'ADS']));
    expect(hold?.decision?.moneyAtStake?.state).toBe('PARTIAL');
    // The raise is still on record as a finding, but it carries no decision: the campaign has one decision, and it is not SCALE.
    expect(hold?.decision?.alsoConsidered.map((a) => a.ruleId)).toContain('ads_headroom_above_break_even');
    const campaign = findings.filter((f) => f.decision?.target?.name === 'Prospecting, best sellers' && f.decision.target.type === 'CAMPAIGN');
    expect(campaign.map((f) => f.decision?.action)).toEqual(['HOLD']);
    // The product behind it is reordered on its own card.
    expect(findings.find((f) => f.decision?.action === 'RESTOCK' && f.decision.target.name === 'Product 2')).toBeDefined();
  });

  it('cuts the campaign that spends on a product about to run out, with the spend that would land on an empty shelf (AHM-258)', async () => {
    const cut = decisionFor(await active(scenario), 'stock_ads_run_out_before_restock', 'Catalog sales');
    expect(cut?.decision?.action).toBe('CUT');
    expect(cut?.decision?.moneyAtStake?.state).toBe('KNOWN');
    expect(cut?.decision?.moneyAtStake?.expected).toBeGreaterThan(0);
    expect(cut?.decision?.because.map((b) => b.domain)).toEqual(expect.arrayContaining(['STOCK', 'ADS']));
  });

  it('says to check the page of the product that stopped selling first, and keeps the ad test as the other option (AHM-258)', async () => {
    const found = await active(scenario);
    expect(found.some((f) => f.ruleId === 'stock_ads_overstock_push' && f.subject?.name === 'Product 5')).toBe(true);
    const first = decisionFor(found, 'product_stopped_selling', 'Product 5');
    expect(first?.decision?.action).toBe('FIX_LANDING');
    expect(first?.decision?.moneyAtStake?.state).toBe('KNOWN');
    expect(first?.decision?.alsoConsidered).toContainEqual(expect.objectContaining({ action: 'SCALE', ruleId: 'stock_ads_overstock_push' }));
  });

  it('fixes the opening of the re-cut whose hook collapsed, against its own earlier weeks, and says what that rests on (AHM-263)', async () => {
    const hook = decisionFor(await active(scenario), 'creative_hook_weak', 'Product 2 · Customer review');
    expect(hook?.decision?.action).toBe('FIX_CREATIVE');
    expect(hook?.decision?.target?.type).toBe('CREATIVE');
    expect(hook?.decision?.moneyAtStake?.state).toBe('UNKNOWN');
    expect(hook?.why).toContain('its own earlier 3 weeks');
    expect(JSON.stringify(hook)).toContain('Based on checkpoints the platform reports, not a second-by-second view.');
  });

  it('replaces the creative that wears out, from three weeks of rising frequency and a falling click rate (AHM-263)', async () => {
    const fatigue = decisionFor(await active(scenario), 'creative_fatigue', 'Product 1 · Product story');
    expect(fatigue?.decision?.action).toBe('FIX_CREATIVE');
    expect(fatigue?.why).toMatch(/frequency \d(\.\d+)? → \d(\.\d+)? → \d(\.\d+)?/);
  });

  it('scales the re-cut that beats its earlier self at every step, with enough orders credited by the pixel, and stock that can fill them (AHM-263)', async () => {
    const winner = decisionFor(await active(scenario), 'creative_winner_scale', 'Product 1 · Product story');
    expect(winner?.decision?.action).toBe('SCALE');
    expect(winner?.decision?.target?.type).toBe('CREATIVE');
  });

  it('asks for costs on the campaign whose product has none, instead of guessing', async () => {
    const fill = decisionFor(await active(scenario), 'ads_fill_costs_to_unlock', 'Shopping, gift box');
    expect(fill?.decision?.action).toBe('FILL_COSTS');
    expect(fill?.decision?.moneyAtStake?.state).toBe('UNKNOWN');
  });

  it('fixes the landing page of the campaign that buys nothing instead of cutting an ad that is fine (AHM-260)', async () => {
    const findings = await active(scenario);
    const fix = decisionFor(findings, 'funnel_first_broken_stage', 'Prospecting, new customers');
    expect(fix?.decision?.action).toBe('FIX_LANDING');
    expect(fix?.decision?.target?.type).toBe('CAMPAIGN');
    expect(fix?.decision?.because.map((b) => b.domain)).toEqual(['FUNNEL', 'ADS']);
    expect(fix?.why).toContain('Cutting the budget would not fix it.');
    // The cut stays on record as considered, but the campaign has one decision and it is not the cut. It is also not called below break-even.
    expect(fix?.decision?.alsoConsidered.map((a) => a.ruleId)).toContain('ads_spend_without_purchases');
    const spend = findings.find((f) => f.ruleId === 'ads_spend_without_purchases' && f.subject.name === 'Prospecting, new customers');
    expect(spend?.decision ?? null).toBeNull();
    expect(findings.filter((f) => f.ruleId === 'ads_below_break_even' && f.decision?.target?.name === 'Prospecting, new customers')).toEqual([]);
  });

  it('judges no other demo campaign broken, because their funnels look alike (AHM-260)', async () => {
    const funnel = (await active(scenario)).filter((f) => f.ruleId.startsWith('funnel_'));
    expect(funnel.map((f) => f.subject.name)).toEqual(['Prospecting, new customers']);
  });

  it('reads the chain from ad to purchase for every campaign with enough visits, naming the landing page as the first break (AHM-260)', async () => {
    const read = await inDemo(scenario, () => storefrontService.campaignChains(storeId));
    expect(read.notes[0]).toContain('The ad step counts the last 7 days, the steps on your store the last 14');
    expect(read.state).toBe('READY');
    // Visits from Google ads carry no campaign id, so they are paid visits no campaign is known for.
    expect(read.linkedShare).toBeGreaterThan(0.7);
    expect(read.linkedShare).toBeLessThan(0.9);
    const none = read.chains.find((c) => c.name === 'Prospecting, new customers')!;
    expect(none.firstBroken).toBe('LANDING');
    expect(none.adHealthy).toBe(true);
    expect(none.steps.map((s) => s.stage)).toEqual(['AD', 'LANDING', 'CART', 'CHECKOUT', 'PURCHASE']);
    expect(read.chains.filter((c) => c.firstBroken === 'LANDING' || c.firstBroken === 'CART' || c.firstBroken === 'CHECKOUT' || c.firstBroken === 'PURCHASE').map((c) => c.name)).toEqual(['Prospecting, new customers']);
  });

  it('does not scale or cut the campaign that sits between break-even and headroom', async () => {
    const lowStock = (await active(scenario)).filter((f) => f.ruleId.startsWith('ads_') && f.decision?.target?.name === 'Catalog sales');
    expect(lowStock).toEqual([]);
  });

  it('shows low stock under a running ad as a restock decision', async () => {
    const restock = (await active(scenario)).find((f) => f.decision?.action === 'RESTOCK' && f.decision.target.name === 'Product 3');
    expect(restock?.ruleId).toBe('inventory_stockout_before_restock');
  });
});

describe('the demo store serves the top recommendations over HTTP', () => {
  async function appFor(role: 'OWNER' | 'VIEWER') {
    vi.spyOn(demoService, 'acquireDemoDataset').mockImplementation(async (_storeId, scenario = 'no-courier') => ({ client: datasets[scenario].client, release() {} }));
    const token = await issueAccessToken(demoId(`user:${role}`), [{ storeId, role }]);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.context = {};
      next();
    });
    app.use(rejectDemoMutations);
    app.use('/v1/stores/:storeId/findings', advisorFeedRouter);
    app.use('/v1/stores/:storeId/report-schedules', reportScheduleRouter);
    app.use('/v1/stores/:storeId/reports', reportRouter);
    app.use('/v1/stores/:storeId/report-links', reportLinkRouter);
    app.use('/v1/stores/:storeId/exports', exportRouter);
    app.use('/v1/stores/:storeId/data-quality', dataQualityRouter);
    app.use('/v1/stores/:storeId/tracking', storefrontRouter);
    app.use('/v1/stores/:storeId/event-delivery', deliveryHealthRouter);
    app.use('/v1/stores/:storeId/creatives', creativesRouter);
    app.use('/v1/stores/:storeId/business-brain/coverage', brainCoverageRouter);
    app.use('/v1/stores/:storeId/business-brain', brainRouter);
    app.use(errorHandler);
    return { app, token };
  }
  const get = async (role: 'OWNER' | 'VIEWER', path: string, scenario?: string) => {
    const { app, token } = await appFor(role);
    const call = request(app).get(`/v1/stores/${storeId}/findings${path}`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo');
    return scenario ? call.set('X-Metrico-Demo-Scenario', scenario) : call;
  };

  it.each(SCENARIOS)('the report email of the %s store can be opened with demo data, but not by someone who may not see money', async (scenario) => {
    const call = async (role: 'OWNER' | 'VIEWER', path: string) => {
      const { app, token } = await appFor(role);
      return request(app).get(`/v1/stores/${storeId}/report-schedules${path}`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo').set('X-Metrico-Demo-Scenario', scenario);
    };
    const settings = await call('OWNER', '/emails');
    expect(settings.status, JSON.stringify(settings.body)).toBe(200);
    expect(settings.body).toMatchObject({ emails: ['owner@example.com'], weekly: { on: true }, dataMode: { scenario } });
    const preview = await call('OWNER', '/emails/preview?report=weekly');
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.html).toContain('What to do next');
    expect((await call('VIEWER', '/emails/preview?report=weekly')).status).toBe(403);
  });

  it.each(SCENARIOS)('the Reports page of the %s store: every kind of report, link and send is there, and nothing can be changed', async (scenario) => {
    const { app, token } = await appFor('OWNER');
    const as = (call: request.Test) => call.set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo').set('X-Metrico-Demo-Scenario', scenario);
    const read = async (path: string) => {
      const response = await as(request(app).get(`/v1/stores/${storeId}/${path}`));
      expect(response.status, `${path} ${JSON.stringify(response.body)}`).toBe(200);
      return response;
    };
    const library = (await read('reports?limit=100&includeSuperseded=true')).body as { items: Array<{ id: string; type: string; version: number; completeness: string; createdAt: string; periodTo?: string }>; dataMode: unknown };
    expect(library.dataMode).toMatchObject({ mode: 'DEMO', scenario });
    expect(new Set(library.items.map((r) => r.type))).toEqual(new Set(['WEEKLY_REVIEW', 'MONTHLY_REVIEW', 'MONEY_SUMMARY', 'WEEKLY_BUSINESS_REVIEW', 'DELIVERY_SUMMARY', 'PROFIT_AND_LOSS', 'ADS_REPORT', 'STOCK_REPORT', 'PRODUCT_REPORT', 'CUSTOMER_REPORT', 'MONTH_END_PACK']));
    expect(library.items.every((r) => Date.parse(r.createdAt) <= Date.now())).toBe(true);
    // Without a courier the delivery results are missing, and the reports that have them say so.
    expect(library.items.filter((r) => r.completeness === 'PARTIAL').map((r) => r.type).sort()).toEqual(scenario === 'courier' ? [] : ['DELIVERY_SUMMARY', 'DELIVERY_SUMMARY', 'WEEKLY_BUSINESS_REVIEW', 'WEEKLY_BUSINESS_REVIEW']);
    // The five newer reports hold sheets with something in them, and every one prints.
    for (const [type, sections] of Object.entries({ ADS_REPORT: ['adsReport'], STOCK_REPORT: ['stockReport'], PRODUCT_REPORT: ['productReport'], CUSTOMER_REPORT: ['customerReport'], MONTH_END_PACK: ['monthCosts', 'owedMoney'] })) {
      const { id } = library.items.find((r) => r.type === type)!;
      const { content } = (await read(`reports/${id}`)).body as { content: Record<string, { sheet: number; figures: Array<{ value: number | null }>; tables: Array<{ rows: unknown[] }> }> };
      for (const section of sections) {
        expect(content[section], `${type} ${section}`).toMatchObject({ sheet: 1, currency: 'USD' });
        expect(content[section]!.figures.some((f) => f.value !== null)).toBe(true);
        expect(content[section]!.tables.every((t) => t.rows.length > 0), `${type} ${section} has empty lists`).toBe(true);
      }
      expect((await read(`exports/reports/${id}`)).headers['content-type']).toContain('application/pdf');
    }
    const corrected = library.items.find((r) => r.version === 2)!;
    const detail = (await read(`reports/${corrected.id}`)).body;
    expect(detail).toMatchObject({ isLatest: true, correctionReason: 'The cost of a product was corrected' });
    expect(detail.versions).toHaveLength(2);
    expect(detail.content.money.netProfit.value).not.toBeNull();
    const pdf = await read(`exports/reports/${corrected.id}`);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.headers['content-disposition']).toContain('filename="demo-');
    expect((await read('exports/profit-and-loss')).text).toContain('Net sales');

    const { links } = (await read('report-links')).body as { links: Array<{ id: string; reportId: string; status: string; createdAt: string; revokedAt: string | null; lastViewedAt: string }> };
    expect(links.map((l) => l.status).sort()).toEqual(['ACTIVE', 'EXPIRED', 'REVOKED']);
    for (const link of links) {
      expect(Date.parse(link.createdAt)).toBeLessThanOrEqual(Date.parse(link.lastViewedAt));
      if (link.revokedAt) expect(Date.parse(link.createdAt)).toBeLessThan(Date.parse(link.revokedAt));
      // A link is made after its report.
      expect(Date.parse(link.createdAt)).toBeGreaterThanOrEqual(Date.parse(library.items.find((r) => r.id === link.reportId)!.createdAt));
    }
    const access = (await read(`report-links/${links.find((l) => l.status === 'EXPIRED')!.id}/access`)).body as { accesses: Array<{ event: string }> };
    expect(access.accesses.map((a) => a.event).sort()).toEqual(['EXPIRED', 'VIEWED', 'VIEWED']);

    const { schedules } = (await read('report-schedules')).body as { schedules: Array<{ id: string; reportType: string; enabled: boolean; nextSendAt: string | null; lastReportId: string; recipients: Array<{ unsubscribed: boolean }> }> };
    expect(schedules).toHaveLength(5);
    expect(schedules.filter((s) => !s.enabled)).toHaveLength(1);
    expect(schedules.filter((s) => s.enabled).every((s) => Date.parse(s.nextSendAt!) > Date.now())).toBe(true);
    expect(schedules.flatMap((s) => s.recipients).filter((r) => r.unsubscribed)).toHaveLength(1);
    expect(schedules.every((s) => library.items.some((r) => r.id === s.lastReportId))).toBe(true);
    const daily = schedules.find((s) => s.reportType === 'MONEY_SUMMARY')!;
    expect(((await read(`report-schedules/${daily.id}/deliveries`)).body as { deliveries: Array<{ result: string }> }).deliveries.map((d) => d.result)).toEqual(['SENT', 'FAILED']);
    await read('report-schedules/templates');
    for (const days of [7, 30, 90]) await read(`data-quality?days=${days}`);

    for (const path of ['reports', 'report-links', 'report-schedules', `reports/${corrected.id}/corrections`]) expect((await as(request(app).post(`/v1/stores/${storeId}/${path}`)).send({})).body.error?.code ?? 'none', path).toBe('DEMO_READ_ONLY');
  });

  it.each(SCENARIOS)('answers the storefront, creative and Business Brain pages of the %s store with demo data, never the real store', async (scenario) => {
    const { app, token } = await appFor('OWNER');
    const read = (path: string) => request(app).get(`/v1/stores/${storeId}/${path}`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo').set('X-Metrico-Demo-Scenario', scenario);
    for (const path of ['tracking/funnel?days=30', 'tracking/funnel/leaks?days=30', 'tracking/campaign-funnel', 'tracking/sessions?days=30', 'tracking/attribution?days=30', 'event-delivery?days=30', 'creatives/top', 'creatives/reads', 'creatives/analysis?days=30', 'business-brain', 'business-brain/coverage']) {
      const response = await read(path);
      expect(response.status, `${path} ${JSON.stringify(response.body)}`).toBe(200);
      expect(response.body.dataMode, path).toMatchObject({ mode: 'DEMO', scenario });
    }
    expect((await read('creatives/top')).body.items.length).toBeGreaterThan(0);
    expect((await read('tracking/attribution?days=30')).body.firstParty.sources.map((s: { label: string }) => s.label)).toEqual(expect.arrayContaining(['TikTok ads', 'Organic search (Google)']));
    // Where real events are sent is an account setting: it has no demo.
    expect((await read('conversion-delivery/destinations')).status).toBe(409);
  });

  it('returns at most five, each with a decision, labelled as demo, with no request for another run', async () => {
    const response = await get('OWNER', '/top');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.dataMode).toMatchObject({ mode: 'DEMO', simulated: true, readOnly: true });
    const items = response.body.items as Array<{ rank: number; finding: { ruleId: string; decision: { action: string } | null; outcome: unknown } }>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(5);
    expect(items.every((item) => item.finding.decision !== null)).toBe(true);
    expect(items.every((item) => 'outcome' in item.finding)).toBe(true);
    expect(response.body.generation.lastSucceededAt).not.toBeNull();
    const actions = items.map((item) => item.finding.decision!.action);
    expect(new Set(actions).size).toBeGreaterThanOrEqual(3);
  });

  it('serves the whole feed and one finding in demo mode', async () => {
    const feed = await get('OWNER', '/');
    expect(feed.status, JSON.stringify(feed.body)).toBe(200);
    const first = (feed.body.items as Array<{ id: string }>)[0]!;
    const detail = await get('OWNER', `/${first.id}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
  });

  it('shows a viewer none of the ad or money decisions', async () => {
    const response = await get('VIEWER', '/top');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const rules = (response.body.items as Array<{ finding: { ruleId: string } }>).map((item) => item.finding.ruleId);
    expect(rules.filter((rule) => rule.startsWith('ads_') || rule.startsWith('stock_ads_') || rule.startsWith('creative_') || rule.startsWith('money_') || rule.startsWith('margin_'))).toEqual([]);
  });

  it('keeps the demo read-only', async () => {
    const { app, token } = await appFor('OWNER');
    const response = await request(app).post(`/v1/stores/${storeId}/findings/anything/status`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo').send({ status: 'DONE' });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('DEMO_READ_ONLY');
  });

  it.each(SCENARIOS)('labels the %s scenario it served and reads that scenario\'s own data', async (scenario) => {
    const response = await get('OWNER', '/top', scenario);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.dataMode.scenario).toBe(scenario);
    expect(response.body.items.length).toBeGreaterThan(0);
  });

  it('refuses a scenario it does not know', async () => {
    const response = await get('OWNER', '/top', 'warehouse');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_DEMO_SCENARIO');
  });
});

describe('the courier demo store has real-like parcels, and the money numbers read them', () => {
  const db = datasets as Record<DemoScenario, { client: Awaited<ReturnType<typeof demoService.createDemoDataset>>['client'] }>;
  const statement = () => inDemo('courier', () => moneyService.read(storeId, moneyQuerySchema.parse({ days: 30, groupBy: 'month', compare: 'false' })));

  it('connects a courier only in the courier scenario', async () => {
    expect(await db['courier'].client.courierConnection.count({ where: { status: 'ACTIVE' } })).toBe(1);
    expect(await db['no-courier'].client.courierConnection.count()).toBe(0);
    expect(await db['no-courier'].client.courierShipment.count()).toBe(0);
  });

  it('gives every order a shipment with a fee, all linked but the few that wait for a person, and a believable mix of outcomes', async () => {
    const client = db['courier'].client;
    // The returned orders of three months ago are from before the past shipments that were imported.
    const { historyImport } = (await client.courierConnection.findFirstOrThrow()).settings as { historyImport: { from: string } };
    const orders = await client.order.count({ where: { shopifyCreatedAt: { gte: historyImport.from } } });
    const forward = await client.courierShipment.findMany({ where: { kind: 'FORWARD' }, select: { status: true, linkedOrderId: true, shippingFeeAmount: true, codAmount: true } });
    expect(forward.length).toBe(orders);
    expect(forward.every((shipment) => shipment.shippingFeeAmount !== null)).toBe(true);
    const waiting = forward.filter((shipment) => shipment.linkedOrderId === null);
    expect(waiting).toHaveLength(4);
    expect(waiting.every((shipment) => ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(shipment.status))).toBe(true);
    const share = (status: string) => forward.filter((shipment) => shipment.status === status).length / orders;
    expect(share('DELIVERED')).toBeGreaterThan(0.7);
    expect(share('DELIVERY_FAILED')).toBeGreaterThan(0.05);
    expect(share('DELIVERY_FAILED')).toBeLessThan(0.25);
    expect(forward.filter((shipment) => ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(shipment.status)).length).toBeGreaterThan(0);
    const cod = forward.filter((shipment) => shipment.codAmount !== null).length / orders;
    expect(cod).toBeGreaterThan(0.55);
    expect(cod).toBeLessThan(0.85);
    // Every refused parcel has its way back. One refused in the last ten days may still be on its way, so only older ones are compared.
    const settled = { linkedOrder: { processedAt: { lt: new Date(Date.now() - 10 * 24 * 3600 * 1000) } } };
    expect(await client.courierShipment.count({ where: { kind: 'RETURN_TO_SENDER', status: 'RETURNED', ...settled } })).toBe(await client.courierShipment.count({ where: { kind: 'FORWARD', status: 'DELIVERY_FAILED', ...settled } }));
  });

  it('refuses the second product far more often than the others', async () => {
    const client = db['courier'].client;
    const rows = await client.courierShipment.findMany({ where: { kind: 'FORWARD' }, select: { status: true, linkedOrder: { select: { lineItems: { select: { title: true } } } } } });
    const rate = (title: string) => {
      const mine = rows.filter((row) => row.linkedOrder?.lineItems[0]?.title === title);
      return mine.filter((row) => row.status === 'DELIVERY_FAILED').length / mine.length;
    };
    expect(rate('Product 2')).toBeGreaterThan(2 * rate('Product 1'));
  });

  it('works shipping cost from the courier fees, with nothing left Unknown', async () => {
    const { total } = (await statement()) as { total: { costs: { shippingCost: { state: string; amount: number | null } } } };
    expect(total.costs.shippingCost.state).toBe('KNOWN');
    expect(total.costs.shippingCost.amount).toBeGreaterThan(0);
  });

  it('turns the courier fee on every returned parcel into a return-shipping cost, once', async () => {
    const client = db['courier'].client;
    const legs = await client.courierShipment.count({ where: { kind: { in: ['RETURN_TO_SENDER', 'CUSTOMER_RETURN'] }, status: 'RETURNED', shippingFeeAmount: { gt: 0 } } });
    expect(legs).toBeGreaterThan(20);
    const costs = await client.returnLossCost.findMany({ select: { component: true, source: true, attachedTo: true, eventId: true } });
    expect(costs).toHaveLength(legs);
    expect(costs.every((cost) => cost.component === 'RETURN_SHIPPING' && cost.source === 'BOSTA_CHARGE')).toBe(true);
    expect(new Set(costs.map((cost) => cost.eventId)).size).toBe(legs);
    // The Money statement reads them: return loss is no longer a Known zero.
    const { total } = (await statement()) as { total: { costs: { returnLoss: { state: string; knownAmount: number } } } };
    expect(total.costs.returnLoss.knownAmount).toBeGreaterThan(0);
  });

  it('gives the product that is refused often a lower margin than the one that is not, and the campaigns use it', async () => {
    const margins = await inDemo('courier', () => breakEvenService.productContributions(storeId));
    const one = margins.get(demoId('decision-product:0'))!;
    const two = margins.get(demoId('decision-product:1'))!;
    expect(two.returnLossRatio).toBeGreaterThan(one.returnLossRatio);
    expect(two.contributionRatio!).toBeLessThan(one.contributionRatio!);
    // The no-courier store records no return loss, so the margins are not shifted there.
    const plain = await inDemo('no-courier', () => breakEvenService.productContributions(storeId));
    expect(plain.get(demoId('decision-product:1'))!.returnLossRatio).toBe(0);
  });

  it('names the refused product in a finding of its own, and only in the courier store', async () => {
    const found = (await active('courier')).find((f) => f.ruleId === 'delivery_product_refusal_loss');
    expect(found?.title).toMatch(/^Product 2 is refused \d+% of the time$/);
    expect(found?.area).toBe('DELIVERY');
    expect((await active('no-courier')).some((f) => f.ruleId === 'delivery_product_refusal_loss')).toBe(false);
  });

  it('counts only the orders that were not brought back in what a campaign is credited with', async () => {
    const credited = await inDemo('courier', async () => {
      const { breakEvenRepository } = await import('../../../src/modules/ads/break-even.repository.js');
      return breakEvenRepository.attributedResults(storeId, new Date(now.getTime() - 60 * 86_400_000), now, 'USD');
    });
    const returned = credited.reduce((sum, row) => sum + row.returnedOrders, 0);
    const all = credited.reduce((sum, row) => sum + row.creditedOrders, 0);
    expect(returned).toBeGreaterThan(0);
    expect(returned).toBeLessThan(all * 0.5);
    expect(credited.reduce((sum, row) => sum + row.orders, 0)).toBe(all - returned);
  });
});

describe.each(SCENARIOS)('the %s demo store has a spread of product margins (AHM-267)', (scenario) => {
  const day = (offset: number) => new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  const leaderboard = (days: number, sort: 'REVENUE' | 'MARGIN_LOW' | 'MARGIN_HIGH') =>
    inDemo(scenario, () => productLeaderboardService.read(storeId, { from: day(days - 1), to: day(0), days, limit: 20, sort } as never, now));
  const marginsOf = (result: Awaited<ReturnType<typeof leaderboard>>) =>
    Object.fromEntries(result.items.map((item) => [item.product.title, item.current.marginPct === null ? null : Math.round(item.current.marginPct * 10) / 10]));

  it('shows margins that differ, and Unknown for a product that did not sell', async () => {
    // One order in six used a 10% code, so the catalog products earn a little under their full margin (65, 45, 65 and 65). A dearer stock order
    // of the third arrived twelve days ago, so it earns a little less again.
    const margins = marginsOf(await leaderboard(30, 'REVENUE'));
    const full: Record<string, number> = { 'Product 1': 65, 'Product 2': 45, 'Product 3': 65, 'Product 4': 65 };
    for (const [title, margin] of Object.entries(full)) {
      expect(margins[title], title).toBeLessThan(margin);
      expect(margins[title], title).toBeGreaterThan(margin - (title === 'Product 3' ? 5 : 2));
      delete margins[title];
    }
    expect(margins).toEqual({ 'Product 5': null, 'Demo · Clearance mug': -20, 'Demo · Slim-fit shirt': 60, 'Demo · Desk lamp': 55, 'Demo · Spare bulbs': 60, 'Demo · Travel bottle': 60 });
  });

  it('shows the slow-moving product as thin once the window reaches back to its last sales', async () => {
    const margin = marginsOf(await leaderboard(90, 'REVENUE'))['Product 5'];
    expect(margin).toBeGreaterThan(16);
    expect(margin).toBeLessThanOrEqual(20);
  });

  it('sorts lowest margin first with Unknown always last, and highest margin first the same way', async () => {
    const low = await leaderboard(90, 'MARGIN_LOW');
    expect(low.items.map((item) => item.product.title).slice(0, 3)).toEqual(['Demo · Clearance mug', 'Product 5', 'Product 2']);
    expect(low.items.at(-1)).toMatchObject({ product: { title: 'Demo · Gift box' }, current: { marginPct: null } });
    const high = await leaderboard(90, 'MARGIN_HIGH');
    expect(high.items[0]?.current.marginPct).toBeGreaterThan(64);
    expect(high.items.at(-1)?.current.marginPct).toBeNull();
    expect(high.ranking.unknownMarginProducts).toBe(1);
  });
});

// Launch check (AHM-231): the same period gives the same number on every screen. Home reads the Money statement, so Home = Money by
// construction; this pins Money = Ads for spend and Money = Products for revenue, in both scenarios.
describe.each(SCENARIOS)('the %s demo store gives one number per period across Money, Ads and Products (AHM-231)', (scenario) => {
  const day = (offset: number) => new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  const from = day(29);
  const to = day(0);

  it('reports the same ad spend on Money and on Ads', async () => {
    const [money, ads] = await inDemo(scenario, () =>
      Promise.all([moneyService.read(storeId, moneyQuerySchema.parse({ from, to, groupBy: 'day', compare: 'false' })), adsService.overview(storeId, { from, to, days: 30 })]),
    );
    const moneySpend = money.total.adSpend as { amount: number | null; state: string };
    const adsSpend = (ads as unknown as { spend: { amount: number | null } }).spend;
    expect(moneySpend.amount).not.toBeNull();
    expect(adsSpend.amount).toBe(moneySpend.amount);
  });

  // Both count a sale on the day it is delivered with a courier, and on the day it is placed without one.
  it('reports the same net product revenue on Money and on Products, less money given back that names no product', async () => {
    const [money, products, goodwill] = await inDemo(scenario, () =>
      Promise.all([
        moneyService.read(storeId, moneyQuerySchema.parse({ from, to, groupBy: 'day', compare: 'false' })),
        productLeaderboardService.read(storeId, { from, to, days: 30, limit: 20, sort: 'REVENUE' } as never, now),
        prisma.refund.findMany({ where: { lineItems: { none: {} }, shippingSubtotal: { not: null }, order: { storeId, isTest: false } } }),
      ]),
    );
    // No product carries such a refund (docs/CALCULATION_RULES.md). The demo has one, in these days.
    const noProduct = goodwill.reduce((sum, r) => sum + Number(r.totalRefunded) - Number(r.shippingSubtotal) - Number(r.shippingTax), 0);
    expect(goodwill).toHaveLength(1);
    expect(products.totals.current.netProductRevenue! - noProduct).toBeCloseTo(money.total.revenue.netRevenue.amount!, 2);
  });
});

describe('the demo store serves the inventory forecast over HTTP, which the stock x ads panel reads', () => {
  it.each(SCENARIOS)('reads days of cover per variant in the %s scenario and keeps writes read-only', async (scenario) => {
    vi.spyOn(demoService, 'acquireDemoDataset').mockImplementation(async (_storeId, requested = 'no-courier') => ({ client: datasets[requested].client, release() {} }));
    const token = await issueAccessToken(demoId('user:OWNER'), [{ storeId, role: 'OWNER' }]);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.context = {};
      next();
    });
    app.use(rejectDemoMutations);
    app.use('/v1/stores/:storeId/inventory', inventoryRouter);
    app.use(errorHandler);

    const response = await request(app).get(`/v1/stores/${storeId}/inventory/forecast`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo').set('X-Metrico-Demo-Scenario', scenario);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.dataMode.scenario).toBe(scenario);
    expect(response.body.items.length).toBeGreaterThanOrEqual(5);

    const read = async (path: string) => {
      const answer = await request(app).get(`/v1/stores/${storeId}/inventory/${path}`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo').set('X-Metrico-Demo-Scenario', scenario);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      expect(answer.body.dataMode.scenario).toBe(scenario);
      return answer.body;
    };
    // The stock buying plan: a supplier with terms, one order on its way and one plan. A second one delivered and is still to be paid.
    const plan = await read('buying-plan');
    expect(plan.totals).toMatchObject({ openPurchases: 2, dueNext30DaysReason: null });
    expect(plan.totals.dueNext30Days).toBeGreaterThan(0);
    expect(plan.suppliers.some((s: { supplierName: string | null; terms: unknown }) => s.supplierName === 'Nile Textiles' && s.terms !== null)).toBe(true);
    expect((await read('suppliers')).suppliers).toEqual([expect.objectContaining({ supplierName: 'Delta Packaging', variants: 0 }), expect.objectContaining({ supplierName: 'Nile Textiles', variants: 2 })]);
    const purchases = await read('purchases');
    expect(purchases.items.map((p: { status: string }) => p.status).sort()).toEqual(['ORDERED', 'PLANNED', 'RECEIVED', 'RECEIVED', 'RECEIVED', 'RECEIVED']);
    // One arrived without its price: nobody knows its total.
    expect(purchases.items.filter((p: { total: number | null }) => p.total === null)).toHaveLength(1);
    for (const p of purchases.items.filter((p: { total: number | null }) => p.total !== null)) expect(p.payments.reduce((sum: number, x: { amount: number }) => sum + x.amount, 0)).toBeCloseTo(p.total, 2);
    expect((await read(`purchases/${purchases.items[0].id}`)).id).toBe(purchases.items[0].id);
    const due = (await active(scenario)).filter((f) => f.ruleId === 'purchase_payment_due').map((f) => f.decision?.target);
    expect(due.map((target) => [target?.type, target?.name]).sort()).toEqual([['PURCHASE', 'Delta Packaging'], ['PURCHASE', 'Nile Textiles']]);

    const write = await request(app).patch(`/v1/stores/${storeId}/inventory/locations/x`).set('Authorization', `Bearer ${token}`).set('X-Metrico-Data-Mode', 'demo').send({ countsTowardStock: false });
    expect(write.status).toBe(409);
    expect(write.body.error.code).toBe('DEMO_READ_ONLY');
  });
});
