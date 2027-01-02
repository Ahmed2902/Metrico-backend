import { prisma } from '../../../src/lib/prisma.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { billingService } from '../../../src/modules/billing/billing.service.js';
import { STRIDE_PLAN_CATALOG } from '../../../src/modules/billing/billing.catalog.js';

import '../../../src/demo-dataset-steps.js';
import '../../../src/product-list-wiring.js';
import { customersService } from '../../../src/modules/customers/index.js';
import { deliveryHealthService } from '../../../src/modules/delivery-health/index.js';
import { storefrontService } from '../../../src/modules/storefront/index.js';
import { sessionParamsSchema } from '../../../src/modules/storefront/storefront.service.js';
import { adsService } from '../../../src/modules/ads/index.js';
import { productLeaderboardService } from '../../../src/modules/analytics/index.js';
import { addDateDays } from '../../../src/lib/store-dates.js';
import { demoContext } from '../../../src/lib/data-mode.js';
import { demoId } from '../../../src/modules/demo/demo.fixture.js';
import { createDemoDataset } from '../../../src/modules/demo/demo.service.js';
import { businessOverviewService } from '../../../src/modules/business-performance/overview.service.js';
import { healthScoreService } from '../../../src/modules/business-performance/health-score.service.js';
import { MonthClosingService, profitAndLossService, vatService, whoOwesWhatService } from '../../../src/modules/business-performance/index.js';
import { moneyService } from '../../../src/modules/business-performance/money.service.js';
import { PriceChangesRepository } from '../../../src/modules/business-performance/price-changes.repository.js';
import { PriceChangesService, priceChangesQuerySchema, priceChangesService } from '../../../src/modules/business-performance/price-changes.service.js';
import { UnifiedProductAdsRepository } from '../../../src/modules/intelligence/index.js';
import { whatIfService } from '../../../src/modules/business-performance/what-if.service.js';
import { guardrailsService } from '../../../src/modules/business-performance/guardrails.service.js';
import { cashFindingSource } from '../../../src/modules/business-performance/cash-findings.source.js';
import { requireCashForecast } from '../../../src/modules/business-performance/cash-forecast-switch.js';
import { cashForecastService } from '../../../src/modules/business-performance/cash-forecast.service.js';
import { cashSettingsService } from '../../../src/modules/business-performance/cash-settings.service.js';
import { monthPaceService } from '../../../src/modules/business-performance/month-pace.service.js';
import { costPerDeliveredOrderService } from '../../../src/modules/business-performance/cost-per-delivered-order.service.js';
import { deliveryService } from '../../../src/modules/delivery/index.js';
import { returnsService, rightNowService, shipmentLinkService } from '../../../src/modules/shipments/index.js';
import { expenseService, operatingCostService, paymentFeeService, returnsService as returnedOrders, salaryService } from '../../../src/modules/costs/index.js';

const storeId = demoId('biz-store');
const catalog = {
  store: { id: storeId, name: 'Test Store', shopifyShopId: '1', myshopifyDomain: 'biz.myshopify.com', currencyCode: 'USD', ianaTimezone: 'America/New_York' },
  products: Array.from({ length: 4 }, (_, i) => ({
    id: demoId(`biz-product:${i}`),
    shopifyProductId: `gid://shopify/Product/${100 + i}`,
    title: `Product ${i + 1}`,
    handle: `product-${i}`,
    imageUrl: `https://cdn.shopify.com/s/files/demo/product-${i}.jpg`,
    variants: [{ id: demoId(`biz-variant:${i}`), shopifyVariantId: `gid://shopify/ProductVariant/${200 + i}`, title: 'Default', price: 49 + i * 10, sku: `SKU-${i}` }],
  })),
};

for (const scenario of ['no-courier', 'courier'] as const) {
  describe(`demo dataset feeds the Business pages (${scenario})`, () => {
    let dataset: Awaited<ReturnType<typeof createDemoDataset>>;
    const mockBilling = () => {
      const billing = { effectivePlan: 'PRO', accessActive: true, entitlements: STRIDE_PLAN_CATALOG.PRO, essentialsAdProvider: 'TIKTOK' };
      vi.spyOn(billingService, 'requireActive').mockResolvedValue(billing as never);
      vi.spyOn(billingService, 'requireAdProviderReadOnly').mockResolvedValue(billing as never);
    };
    beforeEach(mockBilling);
    beforeAll(async () => {
      mockBilling();
      dataset = await createDemoDataset(catalog, new Date(), scenario);
    }, 180_000);
    afterAll(async () => {
      await dataset?.close();
    });
    const demo = <T>(work: () => T) => demoContext.run({ client: dataset.client }, work);

    it('leaves no row that points to a row that is not there', async () => {
      // Filling the demo does not look links up one by one (demo.service.ts), so every link of the schema is checked here.
      const { client } = dataset;
      const links = await client.$queryRaw<{ name: string; child: string; parent: string; columns: string[]; targets: string[] }[]>`
        SELECT c.conname::text AS name, child.relname::text AS child, parent.relname::text AS parent,
          ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i) AS columns,
          ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.i) AS targets
        FROM pg_constraint c JOIN pg_class child ON child.oid = c.conrelid JOIN pg_class parent ON parent.oid = c.confrelid WHERE c.contype = 'f'`;
      expect(links.length).toBeGreaterThan(100);
      const broken: string[] = [];
      for (const link of links) {
        const [row] = await client.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*)::int AS n FROM "${link.child}" c
          WHERE ${link.columns.map((column) => `c."${column}" IS NOT NULL`).join(' AND ')}
            AND NOT EXISTS (SELECT 1 FROM "${link.parent}" p WHERE ${link.columns.map((column, i) => `p."${link.targets[i]}" = c."${column}"`).join(' AND ')})`);
        if (row!.n > 0) broken.push(`${link.name}: ${row!.n}`);
      }
      expect(broken).toEqual([]);
    }, 60_000);

    it('money, health, overview, what-if, guardrails, pace and cost per order all read the demo data', async () =>
      demo(async () => {
        const money = await moneyService.read(storeId, { days: 30, groupBy: 'day', compare: true });
        expect(money.total.orders).toBeGreaterThan(0);
        expect(money.total.revenue.netRevenue.amount).toBeGreaterThan(0);
        const health = await healthScoreService.read(storeId);
        // Without a courier the score stays Unknown rather than a made-up number.
        if (scenario === 'courier') expect(health.score).not.toBeNull();
        expect(health.groups).toHaveLength(3);
        const overview = await businessOverviewService.read(storeId, { days: 30 });
        expect(overview.profitBreakdown.find((l) => l.key === 'netProfit')?.amount).not.toBeUndefined();
        expect(overview.courier.connected).toBe(scenario === 'courier');
        const scenarios = await whatIfService.readScenarios(storeId, { days: 30 }, [{ label: 'Today', overrides: {} }]);
        expect(scenarios.scenarios).toHaveLength(1);
        await guardrailsService.read(storeId, { days: 30 });
        await monthPaceService.read(storeId);
        await costPerDeliveredOrderService.read(storeId, { days: 30 } as never);
        await operatingCostService.operating(storeId, { days: 30 } as never);
      }), 120_000);

    it('the profit and loss counts delivered orders with a courier, and shows refused ones and the ones on their way', async () =>
      demo(async () => {
        const { firstMonth, currentMonth } = await profitAndLossService.range(storeId);
        const months = await profitAndLossService.months(storeId, { from: firstMonth, to: currentMonth });
        const now = await profitAndLossService.read(storeId, { month: currentMonth, figures: 'now' });
        const lists = await Promise.all(months.months.map((m) => profitAndLossService.orders(storeId, { month: m.month, show: 'all', sort: 'date', direction: 'desc', page: 1, limit: 100 })));
        const seen = new Set(lists.flatMap((l) => l.orders.map((o) => o.delivery)));
        if (scenario === 'courier') {
          expect(now.revenue).toMatchObject({ basis: 'DELIVERED', assumed: false });
          expect(months.months.some((m) => (m.pending?.orders ?? 0) > 0)).toBe(true);
          // The few orders from before the courier are Assumed, so all three can be looked at.
          expect(seen).toEqual(new Set(['ASSUMED', 'DELIVERED', 'NOT_DELIVERED']));
        } else {
          expect(now.revenue).toMatchObject({ basis: 'ORDER_PLACED', assumed: true, pending: null });
          expect(seen).toEqual(new Set(['ASSUMED']));
        }
        // The list of a month and its statement are the same orders.
        const live = await profitAndLossService.read(storeId, { month: currentMonth, figures: 'now' });
        expect(lists.at(-1)!.totals!.netSales ?? null).toBe(live.lines.find((l) => l.key === 'netSales')!.amount);
        const { ianaTimezone } = catalog.store;
        const ids = await moneyService.saleIds(storeId, now.range.from, now.range.to, ianaTimezone);
        expect(ids === null ? null : ids.length).toBe(scenario === 'courier' ? now.orders.counted : null);
      }), 60_000);

    it('salaries: one that goes on with its tax and insurance, and one that ended (AHM-330)', async () =>
      demo(async () => {
        const { items } = await salaryService.list(storeId);
        expect(items.map((s) => [s.name, s.state])).toEqual([['Packing team', 'ACTIVE'], ['Season helper', 'ENDED']]);
        const [packing, helper] = items;
        expect([packing!.none, helper!.none.length]).toEqual([[], 3]);
        expect(packing!.incomeTax === null).toBe(scenario !== 'courier');
        expect(packing!.companyInsurance!.fromMonth).toBe(packing!.fromMonth);
        expect(packing!.total).toBeGreaterThan(packing!.gross);
      }), 60_000);

    it('returned orders: some wait for an answer, or count by the setting, and the 60 days of the other pages stay as they are', async () =>
      demo(async () => {
        const open = await returnedOrders.openReturns(storeId, { page: 1, limit: 50 });
        const { backInStockUnlessLost } = await returnedOrders.returnSetting(storeId);
        expect({ backInStockUnlessLost, counts: open.counts }).toEqual(scenario === 'courier' ? { backInStockUnlessLost: true, counts: { unknown: 0, bySetting: 3 } } : { backInStockUnlessLost: false, counts: { unknown: 2, bySetting: 0 } });
        expect(open.orders.every((o) => o.returnedUnits === 1 && o.restockedUnits === 0 && o.orderDate < o.lastRefundDate!)).toBe(true);
        // They are from before the 60 days of the other pages, so nothing there becomes Unknown because of them.
        const { total } = await moneyService.read(storeId, { days: 60, groupBy: 'month', compare: false });
        // Only the refunds of the slim-fit shirt and the one without a product are in it (demo.products.ts). With a courier a refused parcel was never a sale, so its refund lowers nothing.
        const shirts = await prisma.refund.aggregate({ where: { order: { name: { startsWith: 'Demo #misfit' }, ...(scenario === 'courier' ? { courierShipments: { some: { status: 'DELIVERED' } } } : {}) } }, _sum: { totalRefunded: true } });
        expect(Number(shirts._sum.totalRefunded)).toBeGreaterThan(0);
        const { totalRefunded: goodwill, shippingSubtotal, shippingTax } = await prisma.refund.findFirstOrThrow({ where: { lineItems: { none: {} }, shippingSubtotal: { not: null } } });
        expect(total.revenue.refunds.amount).toBeCloseTo(Number(shirts._sum.totalRefunded) + Number(goodwill) - Number(shippingSubtotal) - Number(shippingTax), 2);
      }), 60_000);

    it('products: with a courier the money is that of delivered orders, and units on their way or refused are listed beside it', async () =>
      demo(async () => {
        const { items, totals, revenueBasis } = await productLeaderboardService.read(storeId, { days: 30, limit: 50, images: false } as never);
        expect(revenueBasis).toBe(scenario === 'courier' ? 'DELIVERED' : undefined);
        if (scenario !== 'courier') return expect(items.every((i) => i.current.delivery === undefined)).toBe(true);
        expect(totals.current.delivery!.waitingUnits).toBeGreaterThan(0);
        expect(totals.current.delivery!.notDeliveredUnits).toBeGreaterThan(0);
        expect(totals.current.delivery!.countedUnits).toBeGreaterThan(0);
      }), 60_000);

    it('sales from ads by product: never more than the product sold in all, on the same orders as the Products list', async () =>
      demo(async () => {
        const ads = await adsService.productSales(storeId, { days: 30 } as never);
        const list = await productLeaderboardService.read(storeId, { from: ads.range.from, to: ads.range.to, days: 30, limit: 100, images: false } as never);
        expect(ads.revenueBasis).toBe(scenario === 'courier' ? 'DELIVERED' : undefined);
        expect(ads.items.length).toBeGreaterThan(0);
        const all = new Map(list.items.map((i) => [i.product.id, i.current.netProductRevenue]));
        for (const item of ads.items) expect(item.sales!, item.product.title).toBeLessThanOrEqual(all.get(item.product.id)! + 0.01);
      }), 60_000);

    it('expenses: departments, a cash-only loan and one late payment, in profit and cash (AHM-324)', async () =>
      demo(async () => {
        await expenseService.requireEnabled(storeId);
        const list = await expenseService.list(storeId, { page: 1, limit: 50 });
        expect(list.items.map((e) => e.name).sort()).toEqual(['Accounting software', ...(scenario === 'courier' ? ['Boxes and tape'] : []), 'Customer care team', 'Electricity', 'Extra packing help', 'Packing team', ...(scenario === 'courier' ? ['Packing team, income tax'] : []), 'Packing team, insurance (company)', 'Packing team, insurance (employee)', 'Product photos', 'Season helper', 'Store app plan', 'Van loan', 'Warehouse rent', 'Water bill']);
        expect(list.items.find((e) => e.name === 'Packing team')).toMatchObject({ groupName: 'Salaries', departmentName: 'Packing', category: 'OPERATIONS', state: 'ACTIVE' });
        expect(list.withoutPaymentDay).toEqual([]);
        const late = await expenseService.payments(storeId, { status: 'LATE', page: 1, limit: 50 });
        expect(late.items.map((p) => p.name).sort()).toEqual(['Electricity', 'Store app plan']);
        for (const p of late.items) expect(p.toPay.storeAmount! / p.planned.storeAmount!).toBeCloseTo(p.name === 'Store app plan' ? 1.14 : 1, 2);
        const money = await moneyService.read(storeId, { days: 30, groupBy: 'day', compare: false });
        expect(money.total.fixedCosts.amount).toBeGreaterThan(0);
        expect(money.total.expenses!.byGroup.map((g) => g.name)).toContain('Salaries');
        const month = await expenseService.month(storeId);
        expect(month.cashOnly.total).toBeGreaterThan(0);
        const draft = { name: 'x', kind: 'EXPENSE' as const, amount: 5, groupId: list.items.find((e) => e.groupId)!.groupId, departmentId: null, paidTo: null, notes: null, repeat: 'MONTHLY' as const, payDay: 3, coversMonth: 'SAME' as const, startDate: '2026-01-01', endDate: null, trackPayments: false };
        expect((await expenseService.preview(storeId, draft)).payments).toHaveLength(6);
      }), 60_000);

    it('the last month is closed for the second time, with a bill that came after it (AHM-330)', async () =>
      demo(async () => {
        const { currentMonth, firstMonth } = await profitAndLossService.range(storeId);
        const month = addDateDays(`${currentMonth}-01`, -1).slice(0, 7);
        const statement = await profitAndLossService.read(storeId, { month });
        expect(statement.closing).toMatchObject({ version: 2, rulesChanged: false });
        expect(statement.closing!.changes.map((c) => c.label)).toContain('Utilities');
        expect(statement.closing!.changes.every((c) => c.section === 'EXPENSES')).toBe(true);
        const service = new MonthClosingService();
        const { status, history } = await service.read(storeId, { month });
        expect(status).toBe('CLOSED');
        expect(history.map((h) => [h.version, h.closedBy, h.reopenReason !== null])).toEqual([[2, 'Demo owner', false], [1, 'Demo owner', true]]);
        // An earlier month is open, with its checklist. The demo has 60 days, so now and then there is none.
        const earlier = addDateDays(`${month}-01`, -1).slice(0, 7);
        if (earlier >= firstMonth) expect(await service.read(storeId, { month: earlier })).toMatchObject({ status: 'OPEN', checklist: expect.any(Array) });
      }), 60_000);

    it('who owes what: every state can be looked at (AHM-330)', async () =>
      demo(async () => {
        const answer = await whoOwesWhatService.read(storeId);
        const cod = answer.owedToYou.payouts.find((p) => p.key === 'cod');
        const card = answer.owedToYou.payouts.find((p) => p.key === (scenario === 'courier' ? 'paymob' : 'kashier'))!;
        expect(card).toMatchObject({ kind: 'PAYMENT_COMPANY', basis: 'PAYOUT_DAYS', payoutDays: 3, late: null, reason: null });
        expect(card.amount).toBeGreaterThan(0);
        expect(card.amountAfterFees).toBeLessThan(card.amount!);
        if (scenario === 'courier') {
          expect(cod).toMatchObject({ kind: 'COURIER', name: 'Bosta', basis: 'PAID_UP_TO', payoutDays: 7, assumed: false });
          expect(cod!.late!.amount).toBeGreaterThan(0);
          expect(cod!.amount).toBeGreaterThan(cod!.late!.amount!);
          expect(cod!.notCollectedYet!.orders).toBeGreaterThan(0);
          const orders = await whoOwesWhatService.ordersOf(storeId, { party: 'cod', page: 1, limit: 100 });
          expect(new Set(orders.items.map((o) => o.state))).toEqual(new Set(['LATE', 'EXPECTED', 'NOT_COLLECTED_YET']));
        } else expect(cod).toMatchObject({ name: 'Cash on delivery', assumed: true, basis: null, amount: null, reason: 'PAYOUT_DAYS_NOT_SET' });
        // Without a courier one order was paid in part, so the total is not known: at least the known part.
        expect(answer.owedToYou.customers).toMatchObject(scenario === 'courier' ? { orders: 3, unknownOrders: 0 } : { orders: 4, unknownOrders: 1, amount: null });
        expect(answer.owedToYou.unclearOrders).toBe(scenario === 'courier' ? 0 : 1);
        expect(answer.totals.owedToYou.amount === null).toBe(scenario !== 'courier');
        expect(answer.youOwe.suppliers.map((s) => [s.name, (s.lateAmount ?? 0) > 0]).sort()).toEqual([['Delta Packaging', true], ['Nile Textiles', false]]);
        expect(answer.youOwe.expenses.items.map((e) => [e.name, e.amount]).sort()).toEqual((await expenseService.payments(storeId, { status: 'LATE', page: 1, limit: 50 })).items.map((p) => [p.name, p.toPay.storeAmount]).sort());
        expect(answer.youOwe.plannedPurchases).toBe(1);
        expect(answer.totals.youOwe.amount).toBeGreaterThan(0);
      }), 60_000);

    it('every id is one the routes accept, and every visit of the list opens', async () =>
      demo(async () => {
        const tables = await prisma.$queryRaw<Array<{ name: string }>>`SELECT table_name::text AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'id' AND data_type = 'uuid'`;
        expect(tables.length).toBeGreaterThan(50);
        const wrong: string[] = [];
        for (const { name } of tables) {
          const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id::text AS id FROM "${name}" WHERE id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' LIMIT 1`);
          if (rows[0]) wrong.push(`${name} ${rows[0].id}`);
        }
        expect(wrong).toEqual([]);
        const { items: sessions } = await storefrontService.sessions(storeId, { page: 1, limit: 20 } as never);
        expect(sessions).toHaveLength(20);
        for (const { id } of sessions) expect(await storefrontService.session(storeId, sessionParamsSchema.parse({ id }).id)).toBeTruthy();
      }));

    it('VAT: rates, sales without VAT, older orders that are not split, and bills that do not say (AHM-330)', async () =>
      demo(async () => {
        const { currentMonth, months } = await vatService.months(storeId, {});
        const answers = await Promise.all(months.map((m) => vatService.read(storeId, { month: m.month })));
        for (const [i, answer] of answers.entries()) {
          const { byRate, knownAmount } = answer.collected;
          expect([...byRate!.rates.map((r) => r.vat), byRate!.shipping?.vat ?? 0, byRate!.notSplit?.vat ?? 0].reduce((a, b) => a + b, 0)).toBeCloseTo(knownAmount, 2);
          expect(months[i]).toMatchObject({ collected: { knownAmount }, paid: { knownAmount: answer.paid.knownAmount }, difference: answer.difference });
        }
        const rates = new Set(answers.flatMap((a) => a.collected.byRate!.rates.map((r) => r.rate)));
        expect(rates).toEqual(new Set([14, 5]));
        expect(answers.some((a) => a.collected.byRate!.withoutVat.sales > 0)).toBe(true);
        expect(answers.some((a) => a.collected.byRate!.notSplit !== null)).toBe(true);
        expect(answers.some((a) => a.collected.amount === null)).toBe(scenario !== 'courier');
        const now = answers.find((a) => a.month === currentMonth)!;
        expect(now.paid.invoices.items.map((i) => i.name)).toContain('Shop software invoice');
        expect(now.adBills.map((b) => [b.provider, b.vatPercent]).sort()).toEqual([['GOOGLE_ADS', 14], ['META', 14], ['TIKTOK', 14]]);
        expect(now.paid.ads.items).toHaveLength(3);
        for (const bill of now.paid.ads.items) expect(bill.vat! / bill.amount!).toBeCloseTo(0.14, 2);
        // The courier and the payment company take their fee themselves.
        const fees = answers.flatMap((a) => a.paid.fees.items);
        expect(new Set(fees.map((f) => f.name))).toEqual(new Set(scenario === 'courier' ? ['Bosta', 'Paymob'] : ['Kashier']));
        expect(fees.some((f) => (f.vat ?? 0) > 0)).toBe(true);
        expect(fees.some((f) => f.missing === 'NOT_SAID')).toBe(scenario !== 'courier');
        expect(now.paid.notIncluded).toEqual(scenario === 'courier' ? ['CUSTOMS'] : ['COURIER', 'CUSTOMS']);
        const items = answers.flatMap((a) => [...a.paid.expenses.items, ...a.paid.purchases.items]);
        // The bill that came late does not say its VAT in either store.
        expect(items.find((i) => i.name === 'Water bill')).toMatchObject({ vat: null, missing: 'NOT_SAID', canSay: true });
        expect(items.filter((i) => i.name === 'Packing team').every((i) => i.vat === 0 && i.usuallyNoVat)).toBe(true);
        expect(items.find((i) => i.name === 'Delta Packaging')!.vat === null).toBe(scenario !== 'courier');
        // With a courier this month is complete, so the difference can be looked at. The same VAT is on the profit and loss.
        if (scenario === 'courier') {
          expect(now.difference).not.toBeNull();
          const statement = await profitAndLossService.read(storeId, { month: currentMonth });
          expect(statement.lines.find((l) => l.key === 'taxCollected')!.amount).toBeCloseTo(now.collected.amount!, 2);
        }
      }), 60_000);

    it('customers, visits, regions, shipping, discounts and event delivery look like an ordinary store', async () =>
      demo(async () => {
        const month = { days: 30 } as never;
        const { period } = await customersService.read(storeId, month);
        expect(period.newCustomers).toBeGreaterThan(period.returningCustomers);
        expect(period.repeatRate).toBeGreaterThan(0.15);
        expect(period.repeatRate).toBeLessThan(0.4);

        const { totals } = await storefrontService.funnel(storeId, month);
        expect(totals.rates.sessionToPurchase).toBeGreaterThan(0.015);
        expect(totals.rates.sessionToPurchase).toBeLessThan(0.04);
        // Most orders were seen by the pixel, never all of them.
        const orders = await prisma.order.count({ where: { storeId, processedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } });
        expect(totals.purchaseSessions / orders).toBeGreaterThan(0.5);
        expect(totals.purchaseSessions).toBeLessThan(orders);

        const { byRegion } = await costPerDeliveredOrderService.read(storeId, month);
        expect(byRegion.map((r) => r.label).sort()).toEqual(['Alexandria', 'Asyut', 'Cairo', 'Dakahlia', 'Giza']);

        const paid = await prisma.order.aggregate({ where: { storeId }, _sum: { currentShippingAmount: true, currentTotalDiscountsAmount: true } });
        expect(Number(paid._sum.currentShippingAmount)).toBeGreaterThan(0);
        expect(Number(paid._sum.currentTotalDiscountsAmount)).toBeGreaterThan(0);

        const delivery = (await deliveryHealthService.read(storeId, month)).providers;
        const tiktok = delivery.find((p) => p.provider === 'TIKTOK')!;
        expect(tiktok.purchaseGap.shopifyOrders).toBeGreaterThan(200);
        expect(tiktok.purchases.failed).toBeGreaterThan(0);
        expect(tiktok.purchases.acceptanceRate).toBeGreaterThan(0.9);
        expect(delivery.find((p) => p.provider === 'META')!.state).toBe('NO_DESTINATION');
      }), 60_000);

    if (scenario === 'courier')
      it('parcels without an order wait with the right order suggested, and confirming it gives the order its parcel', async () => {
        const { items, total } = await demo(() => shipmentLinkService.unmatched(storeId, 50));
        expect(total).toBe(4);
        const shown = items.flatMap((item) => item.suggestions);
        expect(shown.find((s) => s.strength === 'LIKELY' && s.reasons.includes('ORDER_NUMBER_IN_NOTE'))).toBeDefined();
        // The parcel without a city can only be a possible match.
        expect(items.find((item) => item.destinationCity === null)!.suggestions.every((s) => s.strength === 'POSSIBLE')).toBe(true);
        for (const item of items) {
          const own = (await dataset.client.order.findMany({ where: { storeId } })).find((o) => demoId(`${storeId}:shipment:${o.id}:forward`) === item.id)!;
          expect(item.suggestions.map((s) => s.orderId)).toContain(own.id);
          await dataset.client.courierShipment.update({ where: { id: item.id }, data: { linkedOrderId: own.id } });
        }
        expect((await demo(() => shipmentLinkService.unmatched(storeId, 50))).total).toBe(0);
      }, 60_000);

    it('the cash forecast has a balance, settings, stock payments and every week worked out', async () =>
      demo(async () => {
        const forecast = await cashForecastService.read(storeId, { weeks: 13, includeSuggested: true, adSpendChangePercent: 0 });
        expect(forecast.weeks).toHaveLength(13);
        expect(forecast.balance).toMatchObject({ ageDays: 0 });
        if (scenario === 'no-courier') {
          // How long cash on delivery takes was never entered here, so the balance is Unknown and the reason is named.
          expect(forecast.missing.map((m) => m.key)).toContain('cod_payout_delay');
          expect(forecast.warning.state).toBe('UNKNOWN');
          expect(forecast.weeks.some((w) => w.closing === null)).toBe(true);
          return;
        }
        // Some suggested orders have no terms or cost, so with them "OK" would be too much to say. Without them it is known.
        expect(forecast.missing.map((m) => m.key)).toEqual(expect.arrayContaining(['supplier_terms']));
        expect(forecast.warning).toMatchObject({ state: 'UNKNOWN', message: expect.stringMatching(/^On what is known, cash stays/) });
        expect((await cashForecastService.read(storeId, { weeks: 13, includeSuggested: false, adSpendChangePercent: 0 })).warning.state).toBe('OK');
        expect(forecast.lowest).not.toBeNull();
        // The table adds up, to the cent of its rounding.
        let balance = forecast.balance!.amount;
        for (const week of forecast.weeks) {
          expect(week.opening!).toBeCloseTo(balance, 1);
          expect(week.net!).toBeCloseTo(week.in.total! - week.out.total!, 1);
          balance = week.closing!;
        }
        expect(forecast.weeks[0]!.in.card! + forecast.weeks[1]!.in.card!).toBeGreaterThan(0);
        expect(forecast.weeks.some((w) => w.in.cod! > 0)).toBe(true);
        const payments = forecast.weeks.flatMap((w) => w.stockPayments);
        expect(payments.some((p) => p.supplierName === 'Nile Textiles' && p.label === 'BALANCE' && !p.suggested)).toBe(true);
        expect(forecast.courier.connected).toBe(true);
        expect((await cashSettingsService.balances(storeId)).items.map((b) => b.note)).toEqual(['Bank and wallet', null]);
      }), 120_000);

    it('the cash forecast is hidden in the demo too: no page, no finding, nothing told to the AI', async () =>
      demo(async () => {
        await expect(requireCashForecast(storeId)).rejects.toMatchObject({ statusCode: 404, code: 'CASH_FORECAST_NOT_ENABLED' });
        expect(await cashFindingSource(storeId, new Date())).toEqual([]);
        expect(await dataset.client.finding.count({ where: { storeId, ruleId: 'cash_runs_low' } })).toBe(0);
      }), 120_000);

    it('two price changes, one that went better and one that went worse, with ad spend named beside them', async () =>
      demo(async () => {
        const res = await priceChangesService.read(storeId, priceChangesQuerySchema.parse({}));
        expect(res.courier.connected).toBe(scenario === 'courier');
        expect(res.recordingSince).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(res.pagination.total).toBe(2);
        const by = Object.fromEntries(res.items.map((i) => [i.productTitle, i]));
        expect(by['Product 1']).toMatchObject({ source: 'SHOPIFY', newPrice: 49, windowDays: 28, verdict: 'BETTER' });
        expect(by['Product 2']).toMatchObject({ source: 'SHOPIFY', oldPrice: 79.65, newPrice: 59, windowDays: 28, verdict: 'WORSE' });
        expect(by['Product 2']!.change.profitPerDay).toBeLessThan(0);
        expect(by['Product 2']!.alsoChanged.map((a) => a.key)).toContain('AD_SPEND');
        expect((await priceChangesService.read(storeId, priceChangesQuerySchema.parse({ productId: catalog.products[0]!.id }))).items).toHaveLength(1);
      }), 120_000);

    it('leaves profit unknown for a refund no product can be charged with, and for one newer than the stored costs', async () =>
      demo(async () => {
        const productId = catalog.products[0]!.id;
        const read = async () => (await priceChangesService.read(storeId, priceChangesQuerySchema.parse({ productId }))).items[0]!;
        const before = await read();
        const { date, order } = await dataset.client.orderLineItem
          .findFirstOrThrow({ where: { productId, order: { shopifyCreatedAt: { gte: new Date(`${before.after.from}T12:00:00Z`), lte: new Date(`${before.after.to}T00:00:00Z`) } } }, select: { order: { select: { id: true, shopifyCreatedAt: true } } } })
          .then((line) => ({ date: line.order.shopifyCreatedAt, order: line.order.id }));
        const line = await dataset.client.orderLineItem.findFirstOrThrow({ where: { orderId: order }, select: { id: true } });
        const old = new Date(date.getTime() - 86_400_000);
        const refund = await dataset.client.refund.create({ data: { orderId: order, shopifyRefundId: 'demo-test-refund', totalRefunded: 5, updatedAt: old } });
        try {
          const unplaced = await read();
          expect(unplaced).toMatchObject({ verdict: 'COST_UNKNOWN', after: { netRevenue: null, profitPerDay: null, units: before.after.units }, before: { profitPerDay: before.before.profitPerDay } });
          expect(unplaced.message).toContain('did not link to a product');
          // Money back is what makes it unknown: a refund of nothing changes nothing.
          await dataset.client.refund.update({ where: { id: refund.id }, data: { totalRefunded: 0, updatedAt: old } });
          expect(await read()).toEqual(before);
          // The same refund placed on the line, but written after the line's costs were worked out.
          await dataset.client.refundLineItem.create({ data: { refundId: refund.id, orderLineItemId: line.id, quantity: 1, subtotal: 5 } });
          await dataset.client.refund.update({ where: { id: refund.id }, data: { totalRefunded: 5, updatedAt: new Date(Date.now() + 60_000) } });
          const stale = await read();
          expect(stale.verdict).toBe('COST_UNKNOWN');
          expect(stale.message).toContain('still being prepared');
        } finally {
          await dataset.client.refundLineItem.deleteMany({ where: { refundId: refund.id } });
          await dataset.client.refund.delete({ where: { id: refund.id } });
        }
      }), 120_000);

    it('reads cancelled units although they are no sales, and parcels that came back with a courier only', async () =>
      demo(async () => {
        const productId = catalog.products[0]!.id;
        const variantId = catalog.products[0]!.variants[0]!.id;
        const read = async () => (await priceChangesService.read(storeId, priceChangesQuerySchema.parse({ productId }))).items[0]!;
        const before = await read();
        const range = { gte: new Date(`${before.before.from}T12:00:00Z`), lte: new Date(`${before.before.to}T23:00:00Z`) };
        const outcomes = async (courierConnected: boolean) => {
          const days = (await new PriceChangesRepository().orderOutcomes({ storeId, timezone: catalog.store.ianaTimezone, variantIds: [variantId], from: range.gte, to: range.lte, courierConnected })).get(variantId)!;
          return [...days.values()].reduce((sum, d) => ({ ordered: sum.ordered + d.orderedUnits, removed: sum.removed + d.removedUnits, lost: sum.lost + d.lostUnits }), { ordered: 0, removed: 0, lost: 0 });
        };
        // The demo store has no cancelled or refunded orders. With a courier some parcels came back.
        expect(await outcomes(false)).toEqual({ ordered: before.before.units, removed: 0, lost: 0 });
        const withParcels = await outcomes(true);
        if (scenario === 'courier') expect(withParcels.lost).toBeGreaterThan(0);
        else expect(withParcels.lost).toBe(0);
        // Every fourth order of the days before, one unit each, is cancelled.
        const orders = await dataset.client.order.findMany({ where: { storeId, shopifyCreatedAt: range, lineItems: { some: { productId } } }, orderBy: [{ shopifyCreatedAt: 'asc' }, { id: 'asc' }], select: { id: true } });
        const cancelled = orders.filter((_, i) => i % 4 === 0).map((o) => o.id);
        await dataset.client.order.updateMany({ where: { id: { in: cancelled } }, data: { cancelledAt: new Date() } });
        try {
          expect(await outcomes(false)).toEqual({ ordered: orders.length, removed: cancelled.length, lost: cancelled.length });
          expect((await read()).before.units).toBe(orders.length - cancelled.length);
        } finally {
          await dataset.client.order.updateMany({ where: { id: { in: cancelled } }, data: { cancelledAt: null } });
        }
        expect(await read()).toEqual(before);
      }), 120_000);

    it('keeps the spend of an ad that was deleted since', async () =>
      demo(async () => {
        const productId = catalog.products[0]!.id;
        const spend = () => new UnifiedProductAdsRepository().exactDailySpend({ storeId, productIds: [productId], from: new Date(Date.now() - 40 * 86_400_000), to: new Date() });
        const before = await spend();
        expect(before.rows.length).toBeGreaterThan(0);
        // Advertised on TikTok and on Meta.
        expect(before.accounts).toEqual(Array(2).fill(expect.objectContaining({ productId, firstDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), lastSyncedAt: expect.any(Date) })));
        const where = { productMappings: { some: { productId } } };
        await dataset.client.advertisingAd.updateMany({ where, data: { deletedAt: new Date() } });
        try {
          expect(await spend()).toEqual(before);
        } finally {
          await dataset.client.advertisingAd.updateMany({ where, data: { deletedAt: null } });
        }
      }), 120_000);

    it('reads older price changes from the orders when nothing was recorded', async () =>
      demo(async () => {
        const repository = new PriceChangesRepository();
        const unrecorded = Object.assign(Object.create(repository) as PriceChangesRepository, { recordingSince: async () => null, recordedPage: async () => ({ total: 0, items: [] }), recordedForProducts: async () => [] });
        const res = await new PriceChangesService(unrecorded).read(storeId, priceChangesQuerySchema.parse({}));
        expect(res.recordingSince).toBeNull();
        expect(res.items.map((i) => [i.productTitle, i.source, i.oldPrice, i.newPrice]).sort()).toEqual([['Product 1', 'ORDERS', 34.3, 49], ['Product 2', 'ORDERS', 79.65, 59]]);
      }), 120_000);

    it('payment methods carry an amount beside the order count', async () =>
      demo(async () => {
        const { gateways } = await paymentFeeService.gateways(storeId, { days: 30 });
        expect(gateways.length).toBeGreaterThan(0);
        for (const g of gateways) {
          expect(g.orders).toBeGreaterThan(0);
          expect(g.amount === null || g.amount >= 0).toBe(true);
          expect(g.unknownAmountOrders).toBeLessThanOrEqual(g.orders);
        }
      }), 120_000);

    it('delivery and shipments read the demo parcels', async () =>
      demo(async () => {
        const range = { days: 30 } as never;
        await deliveryService.overview(storeId, range);
        if (scenario === 'courier') {
          const board = await rightNowService.read(storeId);
          expect(board.courierConnected).toBe(true);
          const returns = await returnsService.read(storeId, { days: 30 });
          expect(returns.courierConnected).toBe(true);
        }
      }), 120_000);
  });
}
