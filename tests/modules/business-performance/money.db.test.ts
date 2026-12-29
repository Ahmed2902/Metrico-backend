import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { UnifiedAdvertisingRepository } from '../../../src/modules/advertising/index.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { profitAndLossOrdersQuerySchema, ProfitAndLossService } from '../../../src/modules/business-performance/profit-and-loss.service.js';
import { MonthClosingRepository } from '../../../src/modules/business-performance/month-closing.repository.js';
import { MonthClosingService } from '../../../src/modules/business-performance/month-closing.service.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { PaymentFeeService } from '../../../src/modules/costs/payment-fee.service.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';
import { ShippingCostService } from '../../../src/modules/costs/shipping.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const d = (iso: string, time = '12:00:00') => new Date(`${iso}T${time}.000Z`);
const NOW = d('2026-03-20');

async function setup(opts: { costForB?: boolean } = {}) {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Money', myshopifyDomain: `money-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Tee', status: 'ACTIVE' } });
  const variantA = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `va-${unique}`, title: 'A' } });
  const variantB = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `vb-${unique}`, title: 'B' } });
  await prisma.variantCost.create({ data: { variantId: variantA.id, amount: 50, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-01-01') } });
  if (opts.costForB) await prisma.variantCost.create({ data: { variantId: variantB.id, amount: 20, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-01-01') } });
  await prisma.paymentFeeRule.create({ data: { storeId: store.id, gatewayKey: 'paymob', displayName: 'Paymob', version: 1, percent: 2, fixedAmount: 1, currencyCode: 'EGP', effectiveFrom: d('2026-01-01') } });

  // Order A: 3 units at 200 (600), 60 discount, one unit refunded and restocked. Charged 580 originally, 40 shipping.
  const a = await prisma.order.create({
    data: {
      storeId: store.id,
      shopifyOrderId: `gid://shopify/Order/${randomUUID()}`,
      name: '#1',
      shopifyCreatedAt: d('2026-03-05'),
      currencyCode: 'EGP',
      currentTotalAmount: 400,
      currentShippingAmount: 40,
      displayFulfillmentStatus: 'FULFILLED',
      lineItems: { create: { shopifyLineItemId: randomUUID(), productId: product.id, variantId: variantA.id, title: 'Tee A', quantity: 3, currentQuantity: 2, originalTotal: 600, discountedTotal: 540 } },
    },
    include: { lineItems: true },
  });
  const refund = await prisma.refund.create({ data: { orderId: a.id, shopifyRefundId: `r-${unique}`, shopifyCreatedAt: d('2026-03-07'), totalRefunded: 180 } });
  await prisma.refundLineItem.create({ data: { refundId: refund.id, orderLineItemId: a.lineItems[0]!.id, quantity: 1, subtotal: 180, restocked: true, restockType: 'RETURN' } });
  await prisma.orderPaymentGateway.create({ data: { storeId: store.id, orderId: a.id, gatewayKey: 'paymob', gatewayName: 'Paymob' } });

  // Order B: one unit at 100, no refund, 30 shipping. Its variant has a cost only when `costForB`.
  const b = await prisma.order.create({
    data: {
      storeId: store.id,
      shopifyOrderId: `gid://shopify/Order/${randomUUID()}`,
      name: '#2',
      shopifyCreatedAt: d('2026-03-06'),
      currencyCode: 'EGP',
      currentTotalAmount: 130,
      currentShippingAmount: 30,
      displayFulfillmentStatus: 'FULFILLED',
      lineItems: { create: { shopifyLineItemId: randomUUID(), productId: product.id, variantId: variantB.id, title: 'Tee B', quantity: 1, currentQuantity: 1, originalTotal: 100, discountedTotal: 100 } },
    },
  });
  await prisma.orderPaymentGateway.create({ data: { storeId: store.id, orderId: b.id, gatewayKey: 'paymob', gatewayName: 'Paymob' } });

  // A cancelled order never counts.
  await prisma.order.create({
    data: { storeId: store.id, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#3', shopifyCreatedAt: d('2026-03-06'), currencyCode: 'EGP', cancelledAt: d('2026-03-06'), currentTotalAmount: 999 },
  });

  await prisma.fixedCost.create({ data: { storeId: store.id, costKey: randomUUID(), version: 1, name: 'Rent', category: 'OPERATIONS', amount: 310, currencyCode: 'EGP', startMonth: '2026-03' } });
  await prisma.oneOffExpense.create({ data: { storeId: store.id, name: 'Shoot', category: 'MARKETING', amount: 20, currencyCode: 'EGP', expenseDate: '2026-03-05' } });

  const account = await prisma.advertisingAccount.create({ data: { storeId: store.id, provider: 'META', providerEntityId: `act-${unique}`, name: 'Meta', currency: 'EGP' } });
  for (const [date, spend] of [['2026-03-05', 25.5], ['2026-03-06', 10]] as const)
    await prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId: account.id, level: 'AD', date: new Date(`${date}T00:00:00.000Z`), currency: 'EGP', spend } });

  // Return handling: inspected recoverable, courier return cost 15 confirmed on the 6th.
  await prisma.returnInspection.create({ data: { storeId: store.id, orderId: a.id, condition: 'RECOVERABLE' } });
  await prisma.returnLossCost.create({
    data: { storeId: store.id, orderId: a.id, eventId: 'e1', component: 'RETURN_SHIPPING', amount: 15, currencyCode: 'EGP', source: 'MERCHANT_ENTERED', reference: 'INV', evidenced: true, confirmedAt: d('2026-03-06') },
  });
  return { storeId: store.id, account, orderA: a, orderB: b };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.returnLossCost.deleteMany({ where: { storeId } });
    await prisma.returnInspection.deleteMany({ where: { storeId } });
    await prisma.advertisingDailyMetric.deleteMany({ where: { account: { storeId } } });
    await prisma.advertisingAccount.deleteMany({ where: { storeId } });
    await prisma.oneOffExpense.deleteMany({ where: { storeId } });
    await prisma.fixedCost.deleteMany({ where: { storeId } });
    await prisma.paymentFeeActual.deleteMany({ where: { storeId } });
    await prisma.orderPaymentGateway.deleteMany({ where: { storeId } });
    await prisma.refundLineItem.deleteMany({ where: { orderLineItem: { order: { storeId } } } });
    await prisma.refund.deleteMany({ where: { order: { storeId } } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.paymentFeeRule.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

function service(adsAccounts: () => Promise<Awaited<ReturnType<UnifiedAdvertisingRepository['selectedAccounts']>>>, courier = false) {
  const costs = new CostService(undefined, () => NOW);
  const repo = new UnifiedAdvertisingRepository();
  const advertising = {
    dailySpend: async (_storeId: string, from: string, to: string) => {
      const accounts = await adsAccounts();
      return {
        connectedProviders: [...new Set(accounts.map((a) => a.provider))],
        channels: [],
        accountCount: accounts.length,
        days: await repo.dailySpend(accounts, new Date(`${from}T00:00:00.000Z`), new Date(`${to}T00:00:00.000Z`), 'EGP'),
        blocked: null as string | null,
      };
    },
  };
  const shipping = new ShippingCostService(undefined, () => NOW);
  if (courier) shipping.rangeRows = (async (...args: Parameters<ShippingCostService['rangeRows']>) => ({ ...(await ShippingCostService.prototype.rangeRows.apply(shipping, args)), courierConnected: true })) as ShippingCostService['rangeRows'];
  return new MoneyService(
    new BusinessPerformanceRepository(),
    new ReturnsService(undefined, costs, () => NOW),
    shipping,
    new PaymentFeeService(undefined, () => NOW),
    new OperatingCostService(undefined, () => NOW),
    advertising as never,
    () => NOW,
  );
}
const accountsOf = (accountId: string, storeId: string) => async () => {
  const rows = await prisma.advertisingAccount.findMany({ where: { id: accountId, storeId } });
  return rows as unknown as Awaited<ReturnType<UnifiedAdvertisingRepository['selectedAccounts']>>;
};

describeDatabase('Money in & out with a real database (AHM-184)', () => {
  it('adds up exactly and shows Unknown where an input is missing', async () => {
    const s = await setup(); // order B has no cost
    const res = await service(accountsOf(s.account.id, s.storeId)).read(s.storeId, { from: '2026-03-05', to: '2026-03-06', days: 2, groupBy: 'day', compare: false });
    const t = res.total;
    expect(res.orders).toMatchObject({ total: 3, cancelled: 1, counted: 2 });
    expect(t.revenue.grossSales.amount).toBe(700);
    expect(t.revenue.discounts.amount).toBe(60);
    expect(t.revenue.refunds.amount).toBe(180);
    expect(t.revenue.netRevenue.amount).toBe(460);
    expect(t.revenue.shippingCharged.amount).toBe(70);
    expect(t.costs.shippingCost.amount).toBe(70); // default source: what the customer paid
    expect(t.shippingProfitLoss.amount).toBe(0);
    // A: 3 sold x 50, 1 restocked back => 100. B has no cost => Unknown, not zero.
    expect(t.costs.cogs).toMatchObject({ amount: null, knownAmount: 100, state: 'PARTIAL', coverage: { known: 1, total: 2 } });
    // Fees: A 2% of (400 + 180) + 1 = 12.6; B 2% of 130 + 1 = 3.6.
    expect(t.costs.paymentFees.amount).toBeCloseTo(16.2, 6);
    expect(t.costs.returnLoss).toMatchObject({ amount: 15, state: 'KNOWN' });
    expect(t.adSpend.amount).toBe(35.5);
    expect(t.adSpend.byChannel.META.amount).toBe(35.5);
    expect(t.oneOffExpenses.amount).toBe(20);
    expect(t.fixedCosts.amount).toBeCloseTo(20, 6); // 310 / 31 days x 2
    expect(t.netProfit.amount).toBeNull();
    expect(t.netProfit.state).toBe('PARTIAL');
    const k = (l: { knownAmount: number }) => l.knownAmount;
    expect(k(t.netProfit)).toBeCloseTo(k(t.revenue.netRevenue) + k(t.revenue.shippingCharged) - k(t.costs.cogs) - k(t.costs.shippingCost) - k(t.costs.paymentFees) - k(t.costs.returnLoss) - k(t.costs.otherCosts) - k(t.adSpend) - k(t.fixedCosts) - k(t.oneOffExpenses), 5);
    expect(res.buckets.map((b) => b.statement.orders)).toEqual([1, 1]);
    expect(res.courier).toMatchObject({ connected: false, mode: 'NO_COURIER', refusedOrderLosses: { state: 'NOT_AVAILABLE', message: 'Connect a courier to see this.' } });
  });

  it('is fully known once every input exists, and the buckets add up to the total', async () => {
    const s = await setup({ costForB: true });
    const res = await service(accountsOf(s.account.id, s.storeId)).read(s.storeId, { from: '2026-03-05', to: '2026-03-06', days: 2, groupBy: 'week', compare: false });
    const t = res.total;
    expect(t.costs.cogs.amount).toBe(120); // 100 + 20
    expect(t.netProfit.state).toBe('KNOWN');
    // 460 + 70 - 120 - 70 - 16.2 - 15 - 0 - 35.5 - 20 - 20 = 233.3
    expect(t.netProfit.amount).toBeCloseTo(233.3, 5);
    expect(res.buckets).toHaveLength(1);
    expect(res.buckets[0]!.statement.netProfit.amount).toBeCloseTo(t.netProfit.amount!, 6);
    // 120 + 70 + 16.2 + 0 + 35.5 + 20 + 20, and the 15 returned-parcel loss stays apart.
    expect(res.buckets[0]!.totalCosts).toBeCloseTo(281.7, 5);
    expect(res.metrics.totalCosts!.value).toBeCloseTo(281.7, 5);
  });

  it('the list of orders behind the profit and loss adds up to its lines, with a cost missing and without', async () => {
    for (const costForB of [false, true]) {
      const s = await setup({ costForB });
      const pnl = new ProfitAndLossService(service(accountsOf(s.account.id, s.storeId)), undefined, undefined, undefined, undefined, undefined, () => NOW);
      const statement = new Map((await pnl.read(s.storeId, { month: '2026-03' })).lines.map((l) => [l.key, l.amount]));
      const list = await pnl.orders(s.storeId, profitAndLossOrdersQuerySchema.parse({ month: '2026-03', sort: 'netSales', direction: 'asc' }));
      for (const key of ['grossSales', 'discounts', 'refunds', 'netSales', 'productCosts', 'shippingCharged', 'shippingCost', 'paymentFees', 'otherOrderCosts'] as const) {
        const line = statement.get(key)!;
        if (line === null) expect(list.totals![key]).toBeNull();
        else expect(list.totals![key]).toBeCloseTo(line, 5);
      }
      expect(list.orders).toHaveLength(2);
      expect(list.orders.every((o) => o.name?.startsWith('#'))).toBe(true);
      expect(list.counts.missing).toBe(costForB ? 0 : 1);
    }
  });

  it('a closed month keeps its figures, shows a late cost as a change, and has a new version after it was opened again', async () => {
    const s = await setup({ costForB: true });
    const other = await setup();
    const APRIL = d('2026-04-03');
    const pnl = new ProfitAndLossService(service(accountsOf(s.account.id, s.storeId)), undefined, undefined, undefined, undefined, undefined, () => APRIL);
    const closing = new MonthClosingService(pnl, undefined, undefined, () => APRIL);
    const month = { month: '2026-03' };
    const net = async () => (await pnl.read(s.storeId, month)).lines.find((l) => l.key === 'netProfit')!.amount!;
    const before = await net();
    const open = await closing.read(s.storeId, month);
    expect(open).toMatchObject({ status: 'OPEN', needsAccept: true, netProfit: { amount: before } }); // Shopify was never read here
    const input = { ...month, fingerprint: open.fingerprint!, acceptMissing: true };
    // Two people press Close at once: one closing.
    const both = await Promise.allSettled([closing.close(s.storeId, randomUUID(), input), closing.close(s.storeId, null, input)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await prisma.monthClosing.count({ where: { storeId: s.storeId } })).toBe(1);
    expect((await pnl.read(s.storeId, month)).closing).toMatchObject({ version: 1, rulesChanged: false, changes: [] });

    await prisma.oneOffExpense.create({ data: { storeId: s.storeId, name: 'Late bill', category: 'MARKETING', amount: 40, currencyCode: 'EGP', expenseDate: '2026-03-20' } });
    expect(await net()).toBe(before);
    expect((await pnl.read(s.storeId, month)).closing!.changes.find((c) => c.key === 'netProfit')).toMatchObject({ closed: before, difference: -40 });

    // The other store sees and touches nothing.
    const repository = new MonthClosingRepository();
    expect([(await repository.inForce(other.storeId, ['2026-03'])).size, (await repository.history(other.storeId, '2026-03')).length, await repository.reopen(other.storeId, '2026-03', null, 'x', APRIL)]).toEqual([0, 0, false]);

    const again = await closing.reopen(s.storeId, null, { ...month, reason: 'Late bill' });
    expect(await net()).toBeCloseTo(before - 40, 5);
    const second = await closing.close(s.storeId, null, { ...month, fingerprint: again.fingerprint!, acceptMissing: true });
    expect(second.history.map((h) => [h.version, h.reopenReason])).toEqual([[2, null], [1, 'Late bill']]);
    expect(second.history[1]!.netProfit.amount).toBe(before);
    // The database itself allows one in force.
    await expect(prisma.monthClosing.create({ data: { storeId: s.storeId, month: '2026-03', version: 9, currencyCode: 'EGP', figures: {}, acceptedMissing: false } })).rejects.toThrow();
  });

  it('compares with the previous period of the same length', async () => {
    const s = await setup({ costForB: true });
    const res = await service(accountsOf(s.account.id, s.storeId)).read(s.storeId, { from: '2026-03-05', to: '2026-03-06', days: 2, groupBy: 'day', compare: true });
    expect(res.comparison?.range).toEqual({ from: '2026-03-03', to: '2026-03-04' });
    expect(res.comparison?.total.orders).toBe(0);
    expect(res.comparison?.changes.netRevenue).toEqual({ absolute: 460, percent: null });
  });

  it('shows the courier-connected mode without changing the numbers', async () => {
    const s = await setup({ costForB: true });
    const off = await service(accountsOf(s.account.id, s.storeId), false).read(s.storeId, { from: '2026-03-05', to: '2026-03-06', days: 2, groupBy: 'day', compare: false });
    const on = await service(accountsOf(s.account.id, s.storeId), true).read(s.storeId, { from: '2026-03-05', to: '2026-03-06', days: 2, groupBy: 'day', compare: false });
    expect(on.courier).toMatchObject({ connected: true, mode: 'COURIER_CONNECTED_OUTCOMES_PENDING' });
    expect(on.courier.refusedOrderLosses.message).toMatch(/still in them/);
    expect(on.total.netProfit.amount).toBe(off.total.netProfit.amount);
  });

  it('ad spend matches the Ads API read for the same period, and an account in another currency is flagged, not summed', async () => {
    const s = await setup();
    const repo = new UnifiedAdvertisingRepository();
    const accounts = await accountsOf(s.account.id, s.storeId)();
    const from = new Date('2026-03-05T00:00:00.000Z');
    const to = new Date('2026-03-06T00:00:00.000Z');
    const daily = await repo.dailySpend(accounts, from, to, 'EGP');
    const api = await repo.metricRows({ accounts, currentFrom: from, currentTo: to, comparisonFrom: new Date('2026-03-03T00:00:00.000Z'), comparisonTo: new Date('2026-03-04T00:00:00.000Z') });
    const apiSpend = api.filter((r) => r.period === 'CURRENT').reduce((sum, r) => sum + r.spend, 0);
    expect(daily.reduce((sum, r) => sum + r.amount, 0)).toBeCloseTo(apiSpend, 6);

    const usd = await prisma.advertisingAccount.create({ data: { storeId: s.storeId, provider: 'TIKTOK', providerEntityId: `tt-${randomUUID()}`, name: 'TT', currency: 'USD' } });
    await prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId: usd.id, level: 'AD', date: from, currency: 'USD', spend: 99 } });
    const mixed = await repo.dailySpend([...accounts, { ...accounts[0]!, id: usd.id, provider: 'TIKTOK' }], from, to, 'EGP');
    expect(mixed.find((r) => r.provider === 'TIKTOK')).toMatchObject({ amount: 0, unavailable: 1 });
  });

  it('counts an account in another currency at the rate of each day, the same in the daily spend and the Ads API read', async () => {
    const s = await setup();
    const repo = new UnifiedAdvertisingRepository();
    // Its own pair of codes, so no other test's rates are touched.
    const [quote, base] = ['XTA', 'XTB'];
    const account = await prisma.advertisingAccount.create({ data: { storeId: s.storeId, provider: 'TIKTOK', providerEntityId: `tt-${randomUUID()}`, name: 'TT', currency: base } });
    const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
    const spend = (date: string, amount: number, conversionValue: number | null) => prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId: account.id, level: 'AD', date: day(date), currency: base, spend: amount, conversions: 1, conversionValue } });
    await Promise.all([spend('2026-03-05', 100, 300), spend('2026-03-07', 10, 20), spend('2026-03-10', 5, null)]);
    try {
      await prisma.fxRate.createMany({ data: [['2026-03-05', '2'], ['2026-03-06', '3']].map(([date, rate]) => ({ source: 'frankfurter-v2', base, quote, rateDate: day(date!), rate: rate!, fetchedAt: new Date() })) });
      const accounts = [{ ...(await accountsOf(s.account.id, s.storeId)())[0]!, id: account.id, provider: 'TIKTOK' as const, currency: base }];
      const daily = await repo.dailySpend(accounts, day('2026-03-05'), day('2026-03-10'), quote);
      // Saturday the 7th uses Friday's rate. Tuesday the 10th has none, so it is unknown.
      expect(daily.sort((a, b) => a.date.localeCompare(b.date)).map((d) => [d.date, d.amount, d.unavailable])).toEqual([['2026-03-05', 200, 0], ['2026-03-07', 30, 0], ['2026-03-10', 0, 1]]);
      const rows = await repo.convertedMetricRows(accounts, [{ period: 'CURRENT', from: day('2026-03-05'), to: day('2026-03-08') }, { period: 'COMPARISON', from: day('2026-03-09'), to: day('2026-03-10') }], quote);
      // The second period has a day that cannot be converted, so it is absent instead of short.
      expect(rows).toEqual([expect.objectContaining({ period: 'CURRENT', currency: quote, spend: 230, conversions: 2, conversionValue: 660, sourceRows: 2 })]);
    } finally {
      await prisma.fxRate.deleteMany({ where: { base } });
    }
  });
});
