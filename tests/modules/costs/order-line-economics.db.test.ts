import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ProductLeaderboardService } from '../../../src/modules/analytics/product-leaderboard/product-leaderboard.service.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { OrderLineEconomicsService } from '../../../src/modules/costs/order-line-economics.service.js';
import { PaymentFeeService } from '../../../src/modules/costs/payment-fee.service.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';
import { ShippingCostService } from '../../../src/modules/costs/shipping.service.js';
import { IntelligenceCommerceReadRepository } from '../../../src/modules/intelligence/read/intelligence-commerce.read.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const d = (iso: string, time = '12:00:00') => new Date(`${iso}T${time}.000Z`);
const NOW = d('2026-03-20');
const query = { from: '2026-03-05', to: '2026-03-06', days: 2, limit: 10 } as never;

/** Order A: 3 x variant A (cost 50), 540 after discounts, 1 unit refunded for 180 and restocked. Order B: 1 x variant B (cost 20) for 100. */
async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Line economics', myshopifyDomain: `line-econ-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Tee', status: 'ACTIVE' } });
  const variantA = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `va-${unique}`, title: 'A' } });
  const variantB = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `vb-${unique}`, title: 'B' } });
  await prisma.variantCost.create({ data: { variantId: variantA.id, amount: 50, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-01-01') } });
  await prisma.variantCost.create({ data: { variantId: variantB.id, amount: 20, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-01-01') } });
  const a = await prisma.order.create({
    data: {
      storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: d('2026-03-05'), currencyCode: 'EGP', currentTotalAmount: 400, displayFulfillmentStatus: 'FULFILLED',
      lineItems: { create: { shopifyLineItemId: randomUUID(), productId: product.id, variantId: variantA.id, title: 'Tee A', quantity: 3, currentQuantity: 2, originalTotal: 600, discountedTotal: 540 } },
    },
    include: { lineItems: true },
  });
  const refund = await prisma.refund.create({ data: { orderId: a.id, shopifyRefundId: `r-${unique}`, shopifyCreatedAt: d('2026-03-07'), totalRefunded: 180 } });
  await prisma.refundLineItem.create({ data: { refundId: refund.id, orderLineItemId: a.lineItems[0]!.id, quantity: 1, subtotal: 180, restocked: true, restockType: 'RETURN' } });
  const b = await prisma.order.create({
    data: {
      storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#2', shopifyCreatedAt: d('2026-03-06'), currencyCode: 'EGP', currentTotalAmount: 100, displayFulfillmentStatus: 'FULFILLED',
      lineItems: { create: { shopifyLineItemId: randomUUID(), productId: product.id, variantId: variantB.id, title: 'Tee B', quantity: 1, currentQuantity: 1, originalTotal: 100, discountedTotal: 100 } },
    },
    include: { lineItems: true },
  });
  return { storeId: store.id, productId: product.id, variantA, variantB, orderA: a, orderB: b };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.orderLineEconomics.deleteMany({ where: { storeId } });
    await prisma.productEconomicsState.deleteMany({ where: { storeId } });
    await prisma.cogsOverride.deleteMany({ where: { storeId } });
    await prisma.costItem.deleteMany({ where: { storeId } });
    await prisma.refundLineItem.deleteMany({ where: { orderLineItem: { order: { storeId } } } });
    await prisma.refund.deleteMany({ where: { order: { storeId } } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

const costs = new CostService(undefined, () => NOW);
const leaderboard = new ProductLeaderboardService();
const economics = new OrderLineEconomicsService();
const read = async (storeId: string) => {
  const result = await leaderboard.read(storeId, query, NOW);
  return result.items[0]!.current;
};
const statement = (storeId: string) =>
  new MoneyService(
    new BusinessPerformanceRepository(),
    new ReturnsService(undefined, costs, () => NOW),
    new ShippingCostService(undefined, () => NOW),
    new PaymentFeeService(undefined, () => NOW),
    new OperatingCostService(undefined, () => NOW),
    { dailySpend: async () => ({ channels: [], connectedProviders: [], accountCount: 0, days: [], blocked: null }) } as never,
    () => NOW,
  ).read(storeId, { from: '2026-03-05', to: '2026-03-06', days: 2, groupBy: 'day', compare: false });

describeDatabase('Product profit from the canonical per-line economics (AHM-241)', () => {
  it('is Unknown, never a free cost, while a line has no row yet', async () => {
    const s = await setup();
    const current = await read(s.storeId);
    expect(current).toMatchObject({ cogs: null, costCoverage: 0, contributionBeforeAds: null, marginPct: null });
  });

  it('equals the Money statement for the same period', async () => {
    const s = await setup();
    await economics.rebuildOrders(s.storeId, [s.orderA.id, s.orderB.id]);
    const current = await read(s.storeId);
    const money = await statement(s.storeId);
    // A: net revenue 360, cost 3x50 less 1 restocked = 100. B: 100 and 20. Product: 460 revenue, 120 cost.
    expect(current).toMatchObject({ netProductRevenue: 460, cogs: 120, costCoverage: 1, contributionBeforeAds: 340, marginPct: 73.91 });
    expect(money.total.revenue.netRevenue.amount).toBe(current.netProductRevenue);
    expect(money.total.costs.cogs.amount).toBe(current.cogs);
  });

  it('reads the same numbers for Advisor evidence as for Products', async () => {
    const s = await setup();
    await economics.rebuildOrders(s.storeId, [s.orderA.id, s.orderB.id]);
    const [row] = await new IntelligenceCommerceReadRepository().getProductEvidenceAggregates({
      storeId: s.storeId, currency: 'EGP', from: d('2026-03-05', '00:00:00'), to: d('2026-03-06', '23:59:59'),
    });
    expect(row).toMatchObject({ factRevenueNet: 460, cogs: 120, costCoveredUnits: 4, costRelevantUnits: 4, revenueUnknownLines: 0 });
  });

  it('changes with a Metrico override, hides the old figure until rebuilt, and never shows a stale profit', async () => {
    const s = await setup();
    await economics.rebuildOrders(s.storeId, [s.orderA.id, s.orderB.id]);
    expect((await read(s.storeId)).contributionBeforeAds).toBe(340);

    await costs.setOverride(s.storeId, null, { scopeType: 'VARIANT', scopeId: s.variantA.id, amount: 70, effectiveFrom: d('2026-03-01') });
    // The old rows are older than the change: they are not used, so the profit is Unknown, not the old 340.
    expect(await read(s.storeId)).toMatchObject({ cogs: null, contributionBeforeAds: null, marginPct: null });

    await economics.ensureWindow(s.storeId, d('2026-03-05', '00:00:00'), d('2026-03-06', '23:59:59'));
    // A: 3 x 70 less 1 restocked = 140. B: 20. Revenue unchanged at 460.
    expect(await read(s.storeId)).toMatchObject({ cogs: 160, contributionBeforeAds: 300, marginPct: 65.22 });
  });

  it('follows what the merchant says about the VAT in product costs, on the product, the statement and the list of costs', async () => {
    const s = await setup();
    await economics.rebuildOrders(s.storeId, [s.orderA.id, s.orderB.id]);
    const cogs = async () => {
      await economics.ensureWindow(s.storeId, d('2026-03-05', '00:00:00'), d('2026-03-06', '23:59:59'));
      const current = await read(s.storeId);
      expect((await statement(s.storeId)).total.costs.cogs.amount).toBe(current.cogs);
      return current.cogs;
    };
    const unit = async () => (await costs.unitCostsAt(s.storeId, [{ variantId: s.variantA.id, productId: s.productId }])).get(s.variantA.id);

    // VAT on top, but not said whether it comes back: as entered.
    await costs.setUnitCostVat(s.storeId, { vatPercent: 14, vatOnTop: true });
    expect(await cogs()).toBe(120);
    // Not got back: 120 and its 14%. The figures of before the answer are not shown any more.
    await costs.setGetsVatBack(s.storeId, false);
    expect((await read(s.storeId)).cogs).toBeNull();
    expect(await cogs()).toBe(136.8);
    expect(await unit()).toMatchObject({ unitCost: 57, enteredCost: 50, paidCost: 57 });
    // Got back: the cost never had VAT in it. The supplier is still paid with VAT.
    await costs.setGetsVatBack(s.storeId, true);
    expect(await cogs()).toBe(120);
    expect(await unit()).toMatchObject({ unitCost: 50, enteredCost: 50, paidCost: 57 });
    // Inside and got back: 120 less its VAT at 20%.
    await costs.setUnitCostVat(s.storeId, { vatPercent: 20, vatOnTop: false });
    expect(await cogs()).toBeCloseTo(100, 4);
    expect(await unit()).toMatchObject({ enteredCost: 50, paidCost: 50 });
    const { variants } = await costs.listVariantCosts(s.storeId, { onlyMissing: false, page: 1, limit: 10 });
    expect(variants.find((v) => v.variantId === s.variantA.id)).toMatchObject({ unitCost: 50, costInProfit: expect.closeTo(41.6667, 3) });
    // Taken back: as entered again.
    await costs.setUnitCostVat(s.storeId, { vatPercent: null, vatOnTop: true });
    expect(await costs.unitCostVat(s.storeId)).toEqual({ vatPercent: null, vatOnTop: false });
    expect(await cogs()).toBe(120);
  });

  it('changes with a custom COGS item and matches the statement', async () => {
    const s = await setup();
    await economics.rebuildOrders(s.storeId, [s.orderA.id, s.orderB.id]);
    await costs.createItem(s.storeId, null, { name: 'Box', category: 'COGS', basis: 'PER_UNIT', amount: 5, scopeType: 'ALL_PRODUCTS', effectiveFrom: d('2026-03-01') });
    await economics.ensureWindow(s.storeId, d('2026-03-05', '00:00:00'), d('2026-03-06', '23:59:59'));
    // The resolver applies a per-unit item to the units still held by the order (2 + 1), so 15 on top of the 120 unit cost.
    const current = await read(s.storeId);
    expect(current).toMatchObject({ cogs: 135, contributionBeforeAds: 325 });
    expect((await statement(s.storeId)).total.costs.cogs.amount).toBe(current.cogs);
  });

  it('changes with an exact COGS reversal once the sweep rebuilds the changed order', async () => {
    const s = await setup();
    await economics.rebuildOrders(s.storeId, [s.orderA.id, s.orderB.id]);
    const window = [d('2026-03-05', '00:00:00'), d('2026-03-06', '23:59:59')] as const;
    expect((await economics.ensureWindow(s.storeId, ...window)).rebuilt).toBe(0);
    // Order B is returned and restocked in full after the rows were built.
    const refund = await prisma.refund.create({ data: { orderId: s.orderB.id, shopifyRefundId: `r-${randomUUID()}`, shopifyCreatedAt: d('2026-03-08'), totalRefunded: 100 } });
    await prisma.refundLineItem.create({ data: { refundId: refund.id, orderLineItemId: s.orderB.lineItems[0]!.id, quantity: 1, subtotal: 100, restocked: true, restockType: 'RETURN' } });
    expect((await economics.ensureWindow(s.storeId, ...window)).rebuilt).toBe(1);
    // B nets to 0 revenue and 0 cost; A stays 360 and 100.
    expect(await read(s.storeId)).toMatchObject({ netProductRevenue: 360, cogs: 100, contributionBeforeAds: 260 });
    expect((await economics.ensureWindow(s.storeId, ...window)).rebuilt).toBe(0);
  });

  it('stays Unknown when one line has no cost at all', async () => {
    const s = await setup();
    await prisma.variantCost.deleteMany({ where: { variantId: s.variantB.id } });
    await economics.rebuildOrders(s.storeId, [s.orderA.id, s.orderB.id]);
    const current = await read(s.storeId);
    expect(current).toMatchObject({ cogs: null, contributionBeforeAds: null });
    expect(current.costCoverage).toBeCloseTo(3 / 4, 6);
  });
});
