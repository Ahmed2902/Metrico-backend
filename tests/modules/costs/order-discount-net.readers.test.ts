import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  store: { findUnique: vi.fn() },
  storeFeatureFlag: { findUnique: vi.fn() },
  order: { findMany: vi.fn() },
  orderLineItem: { findMany: vi.fn() },
  product: { findFirst: vi.fn() },
  productEconomicsState: { findUnique: vi.fn() },
  orderLineEconomics: { findMany: vi.fn() },
  returnInspection: { findMany: vi.fn() },
  returnLossCost: { findMany: vi.fn() },
}));
vi.mock('../../../src/lib/prisma.js', () => ({ prisma: db }));

import { resolveAnalyticsWindows } from '../../../src/lib/store-dates.js';
import { ProductLeaderboardService } from '../../../src/modules/analytics/product-leaderboard/product-leaderboard.service.js';
import { aggregateProducts, AnalyticsRepository, CommerceAnalyticsService, readLineEconomicsFacts } from '../../../src/modules/analytics-core/index.js';
import { orderMoney, orderValues } from '../../../src/modules/business-performance/money-inputs.js';
import { toCostLine } from '../../../src/modules/costs/cost.repository.js';
import { factRowsForOrder } from '../../../src/modules/costs/order-line-economics.service.js';
import { ReturnsRepository } from '../../../src/modules/costs/returns.repository.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';
import { ShopifyMetricsRepository } from '../../../src/modules/shopify/read/shopify-metrics.repository.js';
import { LINES, type Line } from './order-discount-net.fixture.js';

const STORE = 'store-a';
const at = new Date('2026-03-05T12:00:00.000Z');
const NOW = new Date('2026-03-20T12:00:00.000Z');
const store = { id: STORE, currencyCode: 'EGP', ianaTimezone: 'UTC' };

const product = { id: 'p', shopifyProductId: 'gid://p', title: 'Tee', productType: null, vendor: null, status: 'ACTIVE' };
const lineRow = (l: Line, i: number) => ({
  id: `line-${i}`, productId: 'p', variantId: 'v', title: 'Tee', variantTitle: 'A', sku: null, quantity: l.quantity, currentQuantity: l.current,
  originalTotal: l.original, discountedTotal: l.discounted, totalDiscount: l.total, discountAllocations: l.allocations,
  refundLines: l.refunds.map(([quantity, subtotal], n) => ({ quantity, subtotal, tax: null, restocked: false, restockType: null, refund: { id: `r-${i}-${n}` } })),
});

/** Every reader of the contract on the same rows, each through its own repository, with only the database replaced. */
async function readAll(lines: Line[], on: boolean) {
  const orders = lines.map((l, i) => ({ id: `order-${i}`, name: `#${i}`, shopifyCreatedAt: at, currencyCode: 'EGP', cancelledAt: null, displayFulfillmentStatus: 'FULFILLED', lineItems: [lineRow(l, i)], refunds: l.refunds.map((_, n) => ({ id: `r-${i}-${n}`, totalRefunded: null, _count: { lineItems: 1 } })) }));
  db.storeFeatureFlag.findUnique.mockResolvedValue(on ? { enabled: true } : null);
  db.order.findMany.mockResolvedValue(orders);
  db.orderLineItem.findMany.mockResolvedValue(orders.map((o) => ({ ...o.lineItems[0]!, product, variant: null, order: { id: o.id, name: o.name, processedAt: at, shopifyCreatedAt: at, cancelledAt: null, currencyCode: 'EGP' } })));

  const costs = {
    resolveBatch: async (_store: string, _currency: string, rows: Array<{ id: string; lineItems: Array<{ id: string }> }>) =>
      rows.map((o) => ({ orderId: o.id, costs: { lines: o.lineItems.map((l) => ({ lineId: l.id, cogs: { unitCost: 10, source: 'SHOPIFY', versionId: 'c' }, items: [] })), orderItems: [] } })),
  };
  const returns = new ReturnsService(new ReturnsRepository(), costs as never, () => NOW);
  const range = await returns.rangeOrders(STORE, '2026-03-05', '2026-03-05');
  const money = range.rows.map((row) => orderValues(orderMoney({ date: row.orderDate, lines: row.view.economics.lines, unallocatedRefunds: 0, costs: row.resolvedCosts, shipping: null, fees: null })).netRevenue);
  const summary = await returns.productSummary(STORE, { from: '2026-03-05', to: '2026-03-05', days: 1 });

  const facts = (await returns.economicsForOrders(STORE, orders.map((o) => o.id))).flatMap((e) => factRowsForOrder(STORE, e, NOW));
  db.orderLineEconomics.findMany.mockImplementation(async ({ where }: { where: { discountNet: boolean } }) => facts.filter((f) => f.discountNet === where.discountNet));
  const analytics = new AnalyticsRepository();
  const rows = await analytics.getCommerceRows(STORE, at, at);
  const products = aggregateProducts(rows, await readLineEconomicsFacts(STORE, rows.map((r) => r.id)), 'EGP').get('p')!;

  // The SQL aggregate itself needs a database (order-discount-net.db.test.ts); here the service gets the same row worked out in TypeScript.
  const unknown = products.unknownRevenueLines;
  const known = facts.filter((f) => f.revenueNet !== null);
  const aggregate = { period: 'CURRENT', productId: 'p', orderCount: orders.length, soldUnits: products.soldUnits, refundedUnits: products.refundedUnits, productRevenue: products.productRevenue, refunds: products.refunds, rawCogs: 0, costCoveredUnits: 7, costRelevantUnits: 7, factRevenueNet: known.reduce((s, f) => s + f.revenueNet!, 0), revenueUnknownLines: facts.length - known.length, unknownRevenueLines: unknown, recalculatingLines: 0, discountNet: on };
  const leaderboard = await new ProductLeaderboardService(
    { getStoreContext: async () => store } as never,
    { getProductEconomicsAggregates: async () => [aggregate] } as never,
    { getProductsByIds: async () => [product], getCatalogProductCount: async () => 1, listCatalogProductIds: async () => [], getProductImages: async () => new Map() } as never,
  ).read(STORE, { from: '2026-03-05', to: '2026-03-05', days: 1, limit: 1 } as never, NOW);

  const windows = resolveAnalyticsWindows({ from: '2026-03-05', to: '2026-03-05', days: 1 }, 'UTC', NOW);
  const collections = await new CommerceAnalyticsService({ getCollection: async () => ({ id: 'c', title: 'C', products: [{ productId: 'p' }] }), getCommerceRows: async () => rows } as never).collectionPerformance(store as never, windows, 'c');
  db.product.findFirst.mockResolvedValue({ id: 'p', title: 'Tee' });
  const sales = (await new ShopifyMetricsRepository().getProductSales(STORE, 'p', { from: '2026-03-05', to: '2026-03-05', days: 1 } as never))!;
  return { money, summary, products, leaderboard, collections, sales, facts };
}

beforeEach(() => {
  db.store.findUnique.mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'UTC' });
  db.productEconomicsState.findUnique.mockResolvedValue(null);
  db.returnInspection.findMany.mockResolvedValue([]);
  db.returnLossCost.findMany.mockResolvedValue([]);
});

describe('one net for one store (docs/ORDER_DISCOUNTS.md)', () => {
  it('switch on: Money, Products, the leaderboard, returns/products, collections and product sales all say 161', async () => {
    const r = await readAll(LINES, true);
    expect(r.money).toEqual([80, 81, 0, 0]);
    expect(r.summary.products[0]).toMatchObject({ netRevenue: 161, unknownRevenueLines: 0, unknownReasons: {} });
    expect(r.summary.totals).toEqual({ netRevenue: 161, netRevenueKnownSubtotal: 161, unknownRevenueLines: 0, netCogs: 70, netCogsKnownSubtotal: 70, unknownCostLines: 0, currency: 'EGP', mixedCurrencies: false });
    expect(r.products).toMatchObject({ productRevenue: 307.67, netProductRevenue: 161, unknownRevenueLines: 0 });
    expect(r.products.refunds).toBeCloseTo(146.67, 8);
    expect(r.leaderboard.items[0]!.current).toMatchObject({ netProductRevenue: 161, unknownReasons: {} });
    expect(r.leaderboard.totals).toMatchObject({ netProductRevenue: 161, reason: null, unknownRevenueLines: 0, recalculating: false, current: { netProductRevenue: 161 } });
    expect(r.collections.current.netProductRevenue).toBeCloseTo(161, 8);
    expect(r.collections.daily[0]!.netProductRevenue).toBeCloseTo(161, 8);
    expect(r.sales.summary).toMatchObject({ grossSales: '307.67', refundedSales: '146.67', netSales: '161.00', unknownRevenueLines: 0 });
  });

  it('switch off: every reader keeps the number it had', async () => {
    const r = await readAll(LINES, false);
    // Money: Shopify's line total less refunds. 200 - 80, 81, 100 - 66.66, 0. Together 234.34.
    expect(r.money).toEqual([120, 81, 33.34, 0]);
    expect(r.summary.products[0]!.netRevenue).toBe(234.34);
    // Product screens: line totals 381; refunds are the larger of the money and the units' share: 100 (of 200), and 100 (all of it).
    expect(r.products).toMatchObject({ productRevenue: 381, refunds: 200, netProductRevenue: 234.34 });
    expect(r.leaderboard.totals.current).toMatchObject({ productRevenue: 381, refunds: 200, netProductRevenue: 181 });
    expect(r.collections.current).toMatchObject({ productRevenue: 381, refunds: 200, netProductRevenue: 181, unknownRevenueLines: 0 });
    expect(r.sales.summary).toMatchObject({ grossSales: '381.00', refundedSales: '200.00', netSales: '181.00' });
  });

  it('switch on: one unreadable line makes every total unknown, with a reason and a count, never the known part', async () => {
    const r = await readAll([...LINES, { ...LINES[1]!, allocations: null }], true);
    expect(r.money).toEqual([80, 81, 0, 0, null]);
    expect(r.summary.products[0]).toMatchObject({ netRevenue: null, netRevenueKnownSubtotal: 161, revenueStatus: 'INCOMPLETE', unknownRevenueLines: 1, unknownReasons: { netRevenue: 'UNREADABLE_LINES' } });
    expect(r.summary.totals).toMatchObject({ netRevenue: null, netRevenueKnownSubtotal: 161, unknownRevenueLines: 1 });
    const unreadable = { productRevenue: null, refunds: null, netProductRevenue: null, contributionBeforeAds: null, unknownRevenueLines: 1 };
    expect(r.products).toMatchObject(unreadable);
    expect(r.leaderboard.items[0]!.current).toMatchObject({ ...unreadable, marginPct: null, unknownReasons: { productRevenue: 'UNREADABLE_LINES', refunds: 'UNREADABLE_LINES', netProductRevenue: 'UNREADABLE_LINES', contributionBeforeAds: 'UNREADABLE_LINES', marginPct: 'UNREADABLE_LINES' } });
    expect(r.leaderboard.items[0]!.change.netProductRevenue).toBeNull();
    expect(r.leaderboard.totals).toMatchObject({ netProductRevenue: null, reason: 'UNREADABLE_LINES', unknownRevenueLines: 1 });
    expect(r.collections.current).toMatchObject({ productRevenue: null, refunds: null, netProductRevenue: null, unknownRevenueLines: 1 });
    expect(r.collections.topProducts[0]).toMatchObject({ netRevenue: null, unknownRevenueLines: 1 });
    expect(r.sales.summary).toMatchObject({ grossSales: null, netSales: null, unknownRevenueLines: 1 });
  });

  it('a refund above the net value is unknown everywhere, not capped', async () => {
    // Worth 160, refunded 200 in full: the refund looks as if it still held the order discount.
    const before = { ...LINES[0]!, current: 0, refunds: [[2, '200.00']] as Line['refunds'] };
    const r = await readAll([before], true);
    expect(r.money).toEqual([null]);
    expect(r.summary.products[0]).toMatchObject({ netRevenue: null, unknownRevenueLines: 1 });
    expect(r.products).toMatchObject({ netProductRevenue: null, unknownRevenueLines: 1 });
    expect(r.sales.summary).toMatchObject({ netSales: null, unknownRevenueLines: 1 });
    // Switch off, the cap of the product screens stays: 200 - 200.
    expect((await readAll([before], false)).products).toMatchObject({ netProductRevenue: 0, unknownRevenueLines: 0 });
  });

  it('units removed without a refund: Money keeps their revenue, the daily and collection figures leave it out (unchanged)', async () => {
    // 2 units worth 160, one removed and nothing refunded.
    const r = await readAll([{ ...LINES[0]!, refunds: [] }], true);
    expect(r.money).toEqual([160]);
    expect(r.collections.current.netProductRevenue).toBe(80);
  });

  it('rows of the other rule are never used: the profit waits, the live revenue does not', async () => {
    const off = await readAll(LINES, false);
    db.storeFeatureFlag.findUnique.mockResolvedValue({ enabled: true });
    db.orderLineEconomics.findMany.mockImplementation(async ({ where }: { where: { discountNet: boolean } }) => off.facts.filter((f) => f.discountNet === where.discountNet));
    const rows = await new AnalyticsRepository().getCommerceRows(STORE, at, at);
    const metrics = aggregateProducts(rows, await readLineEconomicsFacts(STORE, rows.map((r) => r.id)), 'EGP').get('p')!;
    expect(metrics.netProductRevenue).toBeCloseTo(161, 8);
    expect(metrics).toMatchObject({ cogs: null, contributionBeforeAds: null, recalculating: true, unknownReasons: { cogs: 'RECALCULATING', contributionBeforeAds: 'RECALCULATING' } });
  });
});

describe('a cost that is a percentage of revenue', () => {
  const row = { id: 'l', variantId: 'v', productId: 'p', quantity: 2, currentQuantity: 2, originalTotal: 200, discountedTotal: null, totalDiscount: 0, discountAllocations: [] };
  it('switch off: falls back to the full price; switch on: uses the net, and an unreadable line has no revenue', () => {
    expect(toCostLine({ ...row, discountNet: false, netTotal: null } as never, new Map()).revenue).toBe(200);
    expect(toCostLine({ ...row, discountNet: true, netTotal: 160 } as never, new Map()).revenue).toBe(160);
    expect(toCostLine({ ...row, discountNet: true, netTotal: null } as never, new Map()).revenue).toBeNull();
  });
});
