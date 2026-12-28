import { readFileSync, writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  store: { findUnique: vi.fn() },
  storeFeatureFlag: { findMany: vi.fn() },
  order: { findMany: vi.fn() },
  orderLineItem: { findMany: vi.fn() },
  product: { findFirst: vi.fn() },
  productEconomicsState: { findUnique: vi.fn() },
  orderLineEconomics: { findMany: vi.fn() },
  returnInspection: { findMany: vi.fn() },
  returnSetting: { findUnique: vi.fn() },
  returnLossCost: { findMany: vi.fn() },
}));
vi.mock('../../../src/lib/prisma.js', () => ({ prisma: db }));

import { resolveAnalyticsWindows } from '../../../src/lib/store-dates.js';
import { ProductLeaderboardService } from '../../../src/modules/analytics/product-leaderboard/product-leaderboard.service.js';
import { aggregateProducts, AnalyticsRepository, CommerceAnalyticsService, readLineEconomicsFacts } from '../../../src/modules/analytics-core/index.js';
import { orderMoney, orderValues } from '../../../src/modules/business-performance/money-inputs.js';
import { buildMoneyStatement } from '../../../src/modules/business-performance/money-statement.js';
import { buildMoneyMetrics } from '../../../src/modules/business-performance/money-metrics.js';
import { toCostLine } from '../../../src/modules/costs/cost.repository.js';
import { factRowsForOrder } from '../../../src/modules/costs/order-line-economics.service.js';
import { ReturnsRepository } from '../../../src/modules/costs/returns.repository.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';
import { ShopifyMetricsRepository } from '../../../src/modules/shopify/read/shopify-metrics.repository.js';
import { LINES, TAXED_LINES, UNREAD_TAX, type Line } from './order-discount-net.fixture.js';

const STORE = 'store-a';
const at = new Date('2026-03-05T12:00:00.000Z');
const NOW = new Date('2026-03-20T12:00:00.000Z');
const store = { id: STORE, currencyCode: 'EGP', ianaTimezone: 'UTC' };

const product = { id: 'p', shopifyProductId: 'gid://p', title: 'Tee', productType: null, vendor: null, status: 'ACTIVE' };
const lineRow = (l: Line, i: number) => ({
  id: `line-${i}`, productId: 'p', variantId: 'v', title: 'Tee', variantTitle: 'A', sku: null, quantity: l.quantity, currentQuantity: l.current,
  originalTotal: l.original, discountedTotal: l.discounted, totalDiscount: l.total, discountAllocations: l.allocations, ...(l.tax ? { taxLines: l.tax.lines, priceAfterDiscountsBeforeTax: l.tax.left ?? null } : {}),
  refundLines: l.refunds.map(([quantity, subtotal], n) => ({ quantity, subtotal, tax: l.tax?.refunds?.[n] ?? null, restocked: false, restockType: null, refund: { id: `r-${i}-${n}` } })),
});

const taxOf = (l: Line) => (l.tax ? { taxesIncluded: l.tax.included, currentTotalTaxAmount: l.tax.orderNow, _count: { refunds: l.refunds.length } } : {}) as { taxesIncluded?: boolean | null; currentTotalTaxAmount?: string | null; _count?: { refunds: number } };

/** Every reader of the contract on the same rows, each through its own repository, with only the database replaced. */
async function readAll(lines: Line[], on: boolean, withoutTax = false) {
  const orders = lines.map((l, i) => ({ id: `order-${i}`, name: `#${i}`, shopifyCreatedAt: at, currencyCode: 'EGP', cancelledAt: null, displayFulfillmentStatus: 'FULFILLED', lineItems: [lineRow(l, i)], ...taxOf(l), refunds: l.refunds.map((_, n) => ({ id: `r-${i}-${n}`, totalRefunded: null, lineItems: [{ subtotal: null, tax: null }] })) }));
  db.storeFeatureFlag.findMany.mockResolvedValue([...(on ? [{ key: 'order-discount-net' }] : []), ...(withoutTax ? [{ key: 'sales-without-tax' }] : [])]);
  db.order.findMany.mockResolvedValue(orders);
  db.orderLineItem.findMany.mockResolvedValue(orders.map((o) => ({ ...o.lineItems[0]!, product, variant: null, order: { id: o.id, name: o.name, processedAt: at, shopifyCreatedAt: at, cancelledAt: null, currencyCode: 'EGP', taxesIncluded: o.taxesIncluded, currentTotalTaxAmount: o.currentTotalTaxAmount, _count: o._count } })));

  const costs = {
    resolveBatch: async (_store: string, _currency: string, rows: Array<{ id: string; lineItems: Array<{ id: string }> }>) =>
      rows.map((o) => ({ orderId: o.id, costs: { lines: o.lineItems.map((l) => ({ lineId: l.id, cogs: { unitCost: 10, source: 'SHOPIFY', versionId: 'c' }, items: [] })), orderItems: [] } })),
  };
  const returns = new ReturnsService(new ReturnsRepository(), costs as never, () => NOW);
  const range = await returns.rangeOrders(STORE, '2026-03-05', '2026-03-05');
  const orderMonies = range.rows.map((row) => orderMoney({ date: row.orderDate, lines: row.view.economics.lines, refundedOnOrder: 0, ...(range.withoutTax ? { taxCollected: row.taxCollected } : {}), costs: row.resolvedCosts, shipping: null, fees: null }));
  const money = orderMonies.map((order) => orderValues(order).netRevenue);
  const statement = buildMoneyStatement({ from: '2026-03-05', to: '2026-03-05', groupBy: 'day', orders: orderMonies, days: [], noAdChannels: true, withoutTax: range.withoutTax }).total;
  const summary = await returns.productSummary(STORE, { from: '2026-03-05', to: '2026-03-05', days: 1 });

  const facts = (await returns.economicsForOrders(STORE, orders.map((o) => o.id))).flatMap((e) => factRowsForOrder(STORE, e, NOW));
  db.orderLineEconomics.findMany.mockImplementation(async ({ where }: { where: { discountNet: boolean; withoutTax: boolean } }) => facts.filter((f) => f.discountNet === where.discountNet && f.withoutTax === where.withoutTax));
  const analytics = new AnalyticsRepository();
  const rows = await analytics.getCommerceRows(STORE, at, at);
  const products = aggregateProducts(rows, await readLineEconomicsFacts(STORE, rows.map((r) => r.id)), 'EGP').get('p')!;

  // The SQL aggregate itself needs a database (order-discount-net.db.test.ts); here the service gets the same row worked out in TypeScript.
  const unknown = products.unknownRevenueLines;
  const known = facts.filter((f) => f.revenueNet !== null);
  const aggregate = { period: 'CURRENT', productId: 'p', orderCount: orders.length, soldUnits: products.soldUnits, refundedUnits: products.refundedUnits, productRevenue: products.productRevenue, refunds: products.refunds, rawCogs: 0, costCoveredUnits: 7, costRelevantUnits: 7, factRevenueNet: known.reduce((s, f) => s + f.revenueNet!, 0), revenueUnknownLines: facts.length - known.length, unknownRevenueLines: unknown, taxNotReadLines: facts.filter((f) => f.taxNotRead).length, recalculatingLines: 0, discountNet: on };
  const leaderboard = await new ProductLeaderboardService(
    { getStoreContext: async () => store } as never,
    { getProductEconomicsAggregates: async () => [aggregate] } as never,
    { getProductsByIds: async () => [product], getCatalogProductCount: async () => 1, listCatalogProductIds: async () => [], getProductImages: async () => new Map() } as never,
  ).read(STORE, { from: '2026-03-05', to: '2026-03-05', days: 1, limit: 1 } as never, NOW);

  const windows = resolveAnalyticsWindows({ from: '2026-03-05', to: '2026-03-05', days: 1 }, 'UTC', NOW);
  const collections = await new CommerceAnalyticsService({ getCollection: async () => ({ id: 'c', title: 'C', products: [{ productId: 'p' }] }), getCommerceRows: async () => rows } as never).collectionPerformance(store as never, windows, 'c');
  db.product.findFirst.mockResolvedValue({ id: 'p', title: 'Tee' });
  const sales = (await new ShopifyMetricsRepository().getProductSales(STORE, 'p', { from: '2026-03-05', to: '2026-03-05', days: 1 } as never))!;
  return { money, statement, summary, products, leaderboard, collections, sales, facts };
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
    db.storeFeatureFlag.findMany.mockResolvedValue([{ key: 'order-discount-net' }]);
    db.orderLineEconomics.findMany.mockImplementation(async ({ where }: { where: { discountNet: boolean } }) => off.facts.filter((f) => f.discountNet === where.discountNet));
    const rows = await new AnalyticsRepository().getCommerceRows(STORE, at, at);
    const metrics = aggregateProducts(rows, await readLineEconomicsFacts(STORE, rows.map((r) => r.id)), 'EGP').get('p')!;
    expect(metrics.netProductRevenue).toBeCloseTo(161, 8);
    expect(metrics).toMatchObject({ cogs: null, contributionBeforeAds: null, recalculating: true, unknownReasons: { cogs: 'RECALCULATING', contributionBeforeAds: 'RECALCULATING' } });
  });
});

describe('sales without the tax in prices (docs/SALES_WITHOUT_TAX.md)', () => {
  it('every reader says 340, and the statement shows where the VAT went', async () => {
    const r = await readAll(TAXED_LINES, true, true);
    expect(r.money).toEqual([90, 100, 100, 0, 50]);
    const amounts = Object.fromEntries(Object.entries(r.statement.revenue).map(([key, line]) => [key, line.amount]));
    expect(amounts).toMatchObject({ grossSales: 549, discounts: 22.8, refunds: 159.6, taxInPrices: 26.6, netRevenue: 340 });
    expect(r.statement.taxCollected).toMatchObject({ amount: 49, state: 'KNOWN' });
    expect(r.summary).toMatchObject({ basis: 'DISCOUNTED_TOTAL_WITHOUT_TAX', totals: { netRevenue: 340, unknownRevenueLines: 0 } });
    expect(r.products).toMatchObject({ productRevenue: 480, refunds: 140, netProductRevenue: 340, contributionBeforeAds: 280, unknownReasons: {} });
    expect(r.leaderboard.totals).toMatchObject({ netProductRevenue: 340, reason: null });
    expect(r.collections.current.netProductRevenue).toBeCloseTo(340, 8);
    expect(r.sales.summary).toMatchObject({ grossSales: '480.00', refundedSales: '140.00', netSales: '340.00' });
    expect(r.facts.every((f) => f.discountNet && f.withoutTax && !f.taxNotRead)).toBe(true);
  });

  it('one order whose tax was never read makes the totals Unknown with that reason, and never shows 114', async () => {
    const r = await readAll([...TAXED_LINES, UNREAD_TAX], true, true);
    expect(r.money).toEqual([90, 100, 100, 0, 50, null]);
    expect(r.statement.revenue.netRevenue).toMatchObject({ amount: null, knownAmount: 340, state: 'PARTIAL' });
    expect(r.statement.revenue.taxInPrices).toMatchObject({ amount: null, knownAmount: 26.6, coverage: { known: 5, total: 6 } });
    // The tax of the order as a whole is known, so what was collected is: 49 + 14.
    expect(r.statement.taxCollected).toMatchObject({ amount: 63 });
    expect(r.summary.products[0]).toMatchObject({ netRevenue: null, netRevenueKnownSubtotal: 340, unknownRevenueLines: 1, unknownReasons: { netRevenue: 'TAX_NOT_READ' } });
    expect(r.products).toMatchObject({ productRevenue: null, netProductRevenue: null, unknownRevenueLines: 1, unknownReasons: { netProductRevenue: 'TAX_NOT_READ', contributionBeforeAds: 'TAX_NOT_READ' } });
    expect(r.leaderboard.totals).toMatchObject({ netProductRevenue: null, reason: 'TAX_NOT_READ' });
    expect(r.leaderboard.totals.current.unknownReasons).toMatchObject({ netProductRevenue: 'TAX_NOT_READ' });
    expect(r.sales.summary).toMatchObject({ netSales: null, unknownRevenueLines: 1 });
    expect(r.facts.filter((f) => f.taxNotRead)).toHaveLength(1);
  });

  it('the switch without the discount rule changes nothing, and the discount rule alone keeps the tax in', async () => {
    const off = await readAll(TAXED_LINES, false);
    expect(JSON.stringify(await readAll(TAXED_LINES, false, true))).toBe(JSON.stringify(off));
    expect(off.statement).not.toHaveProperty('taxCollected');
    expect(off.statement.revenue).not.toHaveProperty('taxInPrices');
    // 102.60 + 114 + 100 + 0 + 50.
    expect((await readAll(TAXED_LINES, true)).money).toEqual([102.6, 114, 100, 0, 50]);
  });
});

/** Written by the code before the tax rule (docs/SALES_WITHOUT_TAX.md) and never written again to make a test pass. */
describe('a store without the tax switch', () => {
  it('gets every answer it had, to the byte (the stored rows only say, twice, that the tax rule is off)', async () => {
    const file = new URL('./line-rule.golden.json', import.meta.url);
    const unreadable = [...LINES, { ...LINES[1]!, allocations: null }, { ...LINES[0]!, refunds: [[1, null]] as Line['refunds'] }];
    // `statement` is newer than this file: the five amounts it adds up are in `money`.
    const withoutStamps = (key: string, value: unknown) => (key === 'statement' || ((key === 'withoutTax' || key === 'taxNotRead') && value === false) ? undefined : value);
    const answers = JSON.parse(JSON.stringify({ off: await readAll(LINES, false), on: await readAll(LINES, true), offUnreadable: await readAll(unreadable, false), onUnreadable: await readAll(unreadable, true) }, withoutStamps)) as unknown;
    if (process.env.WRITE_GOLDEN_LINE_RULE === 'true') writeFileSync(file, `${JSON.stringify(answers)}\n`);
    expect(answers).toEqual(JSON.parse(readFileSync(file, 'utf8')));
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

describe('the Money cards of a store that counts sales without tax', () => {
  it('has a VAT card beside discounts, and none for any other store', async () => {
    const card = async (withoutTax: boolean) => {
      const total = (await readAll(TAXED_LINES, true, withoutTax)).statement;
      return buildMoneyMetrics({ current: { total, days: [{ from: '2026-03-05', statement: total }] }, previous: { total, days: [{ from: '2026-03-04', statement: total }], hasData: true } });
    };
    const on = await card(true);
    expect(on.taxInPrices).toMatchObject({ value: 26.6, previous: 26.6 });
    expect(on.grossSales!.value! - on.discounts!.value! - on.refunds!.value! - on.taxInPrices!.value!).toBeCloseTo(on.netRevenue!.value!, 6);
    expect(await card(false)).not.toHaveProperty('taxInPrices');
  });
});
