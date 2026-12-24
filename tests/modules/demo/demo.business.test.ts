import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { billingService } from '../../../src/modules/billing/billing.service.js';
import { STRIDE_PLAN_CATALOG } from '../../../src/modules/billing/billing.catalog.js';

import { demoContext } from '../../../src/lib/data-mode.js';
import { demoId } from '../../../src/modules/demo/demo.fixture.js';
import { createDemoDataset } from '../../../src/modules/demo/demo.service.js';
import { businessOverviewService } from '../../../src/modules/business-performance/overview.service.js';
import { healthScoreService } from '../../../src/modules/business-performance/health-score.service.js';
import { moneyService } from '../../../src/modules/business-performance/money.service.js';
import { whatIfService } from '../../../src/modules/business-performance/what-if.service.js';
import { guardrailsService } from '../../../src/modules/business-performance/guardrails.service.js';
import { cashForecastService } from '../../../src/modules/business-performance/cash-forecast.service.js';
import { cashSettingsService } from '../../../src/modules/business-performance/cash-settings.service.js';
import { monthPaceService } from '../../../src/modules/business-performance/month-pace.service.js';
import { costPerDeliveredOrderService } from '../../../src/modules/business-performance/cost-per-delivered-order.service.js';
import { deliveryService } from '../../../src/modules/delivery/index.js';
import { returnsService, rightNowService } from '../../../src/modules/shipments/index.js';
import { operatingCostService, paymentFeeService } from '../../../src/modules/costs/index.js';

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
    beforeAll(async () => {
      dataset = await createDemoDataset(catalog, new Date(), scenario);
    }, 180_000);
    afterAll(async () => {
      await dataset?.close();
    });
    beforeEach(() => {
      const billing = { effectivePlan: 'PRO', accessActive: true, entitlements: STRIDE_PLAN_CATALOG.PRO, essentialsAdProvider: 'TIKTOK' };
      vi.spyOn(billingService, 'requireActive').mockResolvedValue(billing as never);
      vi.spyOn(billingService, 'requireAdProviderReadOnly').mockResolvedValue(billing as never);
    });
    const demo = <T>(work: () => T) => demoContext.run({ client: dataset.client }, work);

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

    it('the cash forecast has a balance, settings, stock payments and every week worked out', async () =>
      demo(async () => {
        const forecast = await cashForecastService.read(storeId, { weeks: 13, includeSuggested: true, adSpendChangePercent: 0 });
        expect(forecast.weeks).toHaveLength(13);
        expect(forecast.balance).toMatchObject({ ageDays: 0 });
        expect(forecast.warning.state, JSON.stringify(forecast.missing)).not.toBe('UNKNOWN');
        expect(forecast.lowest).not.toBeNull();
        // The table adds up, to the cent of its rounding.
        let balance = forecast.balance!.amount;
        for (const week of forecast.weeks) {
          expect(week.opening!).toBeCloseTo(balance, 1);
          expect(week.net!).toBeCloseTo(week.in.total! - week.out.total!, 1);
          balance = week.closing!;
        }
        expect(forecast.weeks[0]!.in.card! + forecast.weeks[1]!.in.card!).toBeGreaterThan(0);
        expect(forecast.weeks.some((w) => w.in.cod! > 0)).toBe(scenario === 'courier');
        const payments = forecast.weeks.flatMap((w) => w.stockPayments);
        expect(payments.some((p) => p.supplierName === 'Nile Textiles' && p.label === 'BALANCE' && !p.suggested)).toBe(true);
        expect(forecast.courier.connected).toBe(scenario === 'courier');
        expect((await cashSettingsService.balances(storeId)).items.map((b) => b.note)).toEqual(['Bank and wallet', null]);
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
