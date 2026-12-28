import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { UnifiedAdvertisingRepository } from '../../../src/modules/advertising/index.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';
import { ProfitAndLossService, profitAndLossMonthsQuerySchema, profitAndLossOrdersQuerySchema } from '../../../src/modules/business-performance/profit-and-loss.service.js';
import { ProductLeaderboardService } from '../../../src/modules/analytics/product-leaderboard/product-leaderboard.service.js';
import { orderLineEconomicsService } from '../../../src/modules/costs/index.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';
import { CourierReturnChargeService } from '../../../src/modules/costs/courier-return-charge.service.js';
import { CustomersService } from '../../../src/modules/customers/customers.service.js';

/** Profit in every combination of what a store can connect (docs/COURIER_PROFIT.md). The expected figures are worked out by hand. */
const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const d = (day: string) => new Date(`${day}T12:00:00.000Z`);
const NOW = () => d('2026-03-20');
const storeIds: string[] = [];

afterEach(async () => {
  for (const storeId of storeIds.splice(0))
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
      await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.paymentGatewayTransaction.deleteMany({ where: { storeId } });
      await tx.paymentGatewayConnection.deleteMany({ where: { storeId } });
      await tx.returnLossCost.deleteMany({ where: { storeId } });
      await tx.orderLineItem.deleteMany({ where: { order: { storeId } } });
      await tx.orderPaymentGateway.deleteMany({ where: { storeId } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.variantCost.deleteMany({ where: { variant: { storeId } } });
      await tx.productVariant.deleteMany({ where: { storeId } });
      await tx.product.deleteMany({ where: { storeId } });
      await tx.advertisingDailyMetric.deleteMany({ where: { account: { storeId } } });
      await tx.advertisingAccount.deleteMany({ where: { storeId } });
      await tx.paymentFeeRule.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
});

async function shop(courierSince: string | null) {
  const u = randomUUID();
  const { id: storeId } = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${u}`, name: 'Matrix', myshopifyDomain: `mx-${u}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(storeId);
  const product = await prisma.product.create({ data: { storeId, shopifyProductId: u, title: 'P', status: 'ACTIVE' } });
  const variant = await prisma.productVariant.create({ data: { storeId, productId: product.id, shopifyVariantId: u, title: 'V' } });
  await prisma.variantCost.create({ data: { variantId: variant.id, amount: 100, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2025-01-01') } });
  await prisma.paymentFeeRule.create({ data: { storeId, gatewayKey: 'cash_on_delivery_cod', displayName: 'COD', version: 1, percent: 0, fixedAmount: 0, currencyCode: 'EGP', effectiveFrom: d('2025-01-01') } });
  const courier = courierSince === null ? null : await prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', credentialCiphertext: 'x', createdAt: d(courierSince), feeVat: 'INSIDE' } });

  const order = async (name: string, day: string, units: number, price: number, shipping: number, over: { gateway?: string; cancelled?: boolean; fulfilled?: boolean } = {}) => {
    const gatewayKey = over.gateway ?? 'cash_on_delivery_cod';
    const row = await prisma.order.create({
      data: {
        storeId, shopifyOrderId: randomUUID(), name, shopifyCreatedAt: d(day), currencyCode: 'EGP', currentTotalAmount: units * price + shipping, currentSubtotalAmount: units * price, currentShippingAmount: shipping,
        displayFulfillmentStatus: over.fulfilled === false ? 'UNFULFILLED' : 'FULFILLED', displayFinancialStatus: gatewayKey === 'paymob' ? 'PAID' : 'PENDING', ...(over.cancelled ? { cancelledAt: d(day) } : {}),
        lineItems: { create: { shopifyLineItemId: randomUUID(), productId: product.id, variantId: variant.id, title: 'P', quantity: units, currentQuantity: units, originalTotal: units * price, discountedTotal: units * price } },
      },
    });
    await prisma.orderPaymentGateway.create({ data: { storeId, orderId: row.id, gatewayKey, gatewayName: gatewayKey } });
    return row.id;
  };
  const leg = (orderId: string, kind: 'FORWARD' | 'RETURN_TO_SENDER', status: 'DELIVERED' | 'RETURNED' | 'IN_TRANSIT', day: string, fee: number | null, cod: number | null) =>
    prisma.courierShipment.create({ data: { storeId, courierConnectionId: courier!.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind, status, statusOccurredAt: d(day), linkedOrderId: orderId, currencyCode: 'EGP', shippingFeeAmount: fee, codFeeAmount: cod, feeFinal: fee !== null } });
  return { storeId, order, leg };
}

/** The real services. Only the ad accounts are given by hand, so no plan or connection check is needed. */
function services(accountIds: string[] = []) {
  const ads = new UnifiedAdvertisingRepository();
  const advertising = {
    dailySpend: async (storeId: string, from: string, to: string) => {
      const accounts = (await prisma.advertisingAccount.findMany({ where: { storeId, id: { in: accountIds } } })) as never[];
      return { connectedProviders: accounts.length > 0 ? ['META'] : [], channels: [], accountCount: accounts.length, days: await ads.dailySpend(accounts, new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`), 'EGP'), blocked: null };
    },
  };
  const money = new MoneyService(new BusinessPerformanceRepository(), undefined, undefined, undefined, undefined, advertising as never, NOW);
  return { money, pnl: new ProfitAndLossService(money, undefined, undefined, undefined, undefined, undefined, NOW), customers: new CustomersService(undefined, money, NOW) };
}
/** The Products list and the products of the returns report, handed the courier's word as src/product-list-wiring.ts does. */
async function products(storeId: string, money: MoneyService) {
  const courierSales = (id: string, from: string, to: string) => money.courierSales(id, from, to);
  await orderLineEconomicsService.ensureWindow(storeId, d('2026-01-01'), d('2026-03-21'));
  const leaderboard = new ProductLeaderboardService();
  leaderboard.useEnrichment({ breakEven: { productContributions: async () => new Map() }, stock: { read: async () => ({ products: new Map() }) }, courierSales });
  const returns = new ReturnsService(undefined, undefined, NOW);
  returns.useCourierSales(courierSales);
  const range = { from: '2026-03-01', to: '2026-03-20', days: 20 };
  return { list: await leaderboard.read(storeId, { ...range, limit: 10, images: false } as never, NOW()), report: await returns.productSummary(storeId, range) };
}
const march = { from: '2026-03-01', to: '2026-03-20', days: 20, groupBy: 'month' as const, compare: false };

describeDatabase('profit in every combination of ads, courier and Paymob', () => {
  /**
   * 1: Paymob, 4 x 250 + 50 shipping. 2: cash, 2 x 250 + 50. 3: cash, 1 x 300 with free shipping, refused. A unit costs 100.
   * Bosta: 70 a parcel, 5 for the cash of 2, 20 for bringing 3 back. Paymob: 28.5. Ads: 100.
   */
  async function build(has: { ads: boolean; courier: boolean; paymob: boolean }) {
    const s = await shop(has.courier ? '2026-03-01' : null);
    const first = await s.order('#1', '2026-03-05', 4, 250, 50, { gateway: 'paymob' });
    const second = await s.order('#2', '2026-03-05', 2, 250, 50);
    const third = await s.order('#3', '2026-03-05', 1, 300, 0);
    const accountIds: string[] = [];
    if (has.ads) {
      const account = await prisma.advertisingAccount.create({ data: { storeId: s.storeId, provider: 'META', providerEntityId: randomUUID(), name: 'M', currency: 'EGP' } });
      accountIds.push(account.id);
      await prisma.advertisingDailyMetric.create({ data: { metricKey: randomUUID(), accountId: account.id, level: 'AD', date: new Date('2026-03-05T00:00:00Z'), currency: 'EGP', spend: 100 } });
    }
    if (has.paymob) {
      const connection = await prisma.paymentGatewayConnection.create({ data: { storeId: s.storeId, provider: 'PAYMOB', credentialCiphertext: 'x', webhookToken: randomUUID() } });
      await prisma.paymentGatewayTransaction.create({ data: { storeId: s.storeId, connectionId: connection.id, provider: 'PAYMOB', providerTransactionId: randomUUID(), status: 'PAID', kind: 'PAYMENT', amount: 1050, currencyCode: 'EGP', feeAmount: 28.5, feeVatAmount: 3.5, occurredAt: d('2026-03-05'), matchStatus: 'MATCHED', orderId: first } });
    }
    if (has.courier) {
      await s.leg(first, 'FORWARD', 'DELIVERED', '2026-03-08', 70, 0);
      await s.leg(second, 'FORWARD', 'DELIVERED', '2026-03-08', 70, 5);
      await s.leg(third, 'FORWARD', 'RETURNED', '2026-03-08', 70, 0);
      await s.leg(third, 'RETURN_TO_SENDER', 'RETURNED', '2026-03-08', 20, null);
      await new CourierReturnChargeService().sweep(1000);
    }
    return { storeId: s.storeId, ...services(accountIds) };
  }

  // With a courier: 1,500 + 100 - 600 - 210 - 33.5 - 20. Without one every order counts, and shipping costs what customers paid: 1,800 + 100 - 700 - 100 - 28.5.
  it.each([
    { ads: true, courier: true, paymob: true, net: 636.5 },
    { ads: false, courier: true, paymob: true, net: 736.5 },
    { ads: true, courier: false, paymob: true, net: 971.5 },
    { ads: false, courier: false, paymob: true, net: 1071.5 },
    // The card order's fee is not known without Paymob, so profit is Unknown and never a number that is too high.
    { ads: true, courier: true, paymob: false, net: null },
    { ads: false, courier: true, paymob: false, net: null },
    { ads: true, courier: false, paymob: false, net: null },
    { ads: false, courier: false, paymob: false, net: null },
  ])('ads $ads, courier $courier, Paymob $paymob: net profit $net', async ({ net, ...has }) => {
    const { storeId, money, pnl } = await build(has);
    const { total, revenueBasis, courier } = await money.read(storeId, march);
    expect(revenueBasis.applied).toBe(has.courier ? 'DELIVERED' : 'ORDER_PLACED');
    expect(courier.mode).toBe(has.courier ? 'COURIER_CONFIRMED' : 'NO_COURIER');
    expect(total.orders).toBe(has.courier ? 2 : 3);
    expect(total.revenue.netRevenue.amount).toBe(has.courier ? 1500 : 1800);
    expect(total.costs.cogs.amount).toBe(has.courier ? 600 : 700);
    expect(total.costs.shippingCost.amount).toBe(has.courier ? 210 : 100);
    expect(total.costs.returnLoss.amount).toBe(has.courier ? 20 : 0);
    expect(total.costs.paymentFees).toMatchObject(has.paymob ? { amount: has.courier ? 33.5 : 28.5 } : { amount: null, knownAmount: has.courier ? 5 : 0 });
    expect(total.adSpend.amount).toBe(has.ads ? 100 : 0);
    expect(total.netProfit.amount).toBe(net);

    // The profit and loss, its months and its orders say the same.
    const statement = await pnl.read(storeId, { month: '2026-03' });
    const line = (key: string) => statement.lines.find((l) => l.key === key)!.amount;
    expect(line('netProfit')).toBe(net);
    expect(line('netSales')).toBe(has.courier ? 1500 : 1800);
    expect(statement.revenue).toMatchObject({ basis: revenueBasis.applied, assumed: !has.courier });
    expect(statement.orders.counted).toBe(has.courier ? 2 : 3);
    const months = await pnl.months(storeId, profitAndLossMonthsQuerySchema.parse({}));
    expect(months.lines.find((l) => l.key === 'netProfit')!.cells.at(-1)!.amount).toBe(net);
    const orders = await pnl.orders(storeId, profitAndLossOrdersQuerySchema.parse({}));
    expect(orders.totals!.netSales).toBe(line('netSales'));
    expect(orders.totals!.shippingCost).toBe(line('shippingCost'));

    // And so do the product pages: what was ordered stays 7 units, the money is that of the sales.
    const { list, report } = await products(storeId, money);
    expect([list.revenueBasis, report.revenueBasis]).toEqual(has.courier ? ['DELIVERED', 'DELIVERED'] : [undefined, undefined]);
    expect(list.items[0]!.current).toMatchObject({ orderCount: 3, soldUnits: 7, netUnits: has.courier ? 6 : 7, netProductRevenue: line('netSales'), cogs: has.courier ? 600 : 700, contributionBeforeAds: has.courier ? 900 : 1100 });
    expect(list.items[0]!.current.delivery).toEqual(has.courier ? { countedUnits: 6, waitingUnits: 0, notDeliveredUnits: 1 } : undefined);
    expect(report.products[0]).toMatchObject({ unitsSold: 7, netRevenue: line('netSales'), netCogs: has.courier ? 600 : 700 });
    expect(orders.orders.map((o) => o.delivery).sort()).toEqual(has.courier ? ['DELIVERED', 'DELIVERED', 'NOT_DELIVERED'] : ['ASSUMED', 'ASSUMED', 'ASSUMED']);
  });

  it('counts the VAT on the ad bill for a business that does not get it back, the same on Money, the statement and the VAT page', async () => {
    const { storeId, money, pnl } = await build({ ads: true, courier: false, paymob: true });
    await prisma.adBillVat.create({ data: { storeId, provider: 'META', percent: 14 } });
    expect((await money.read(storeId, march)).total).toMatchObject({ netProfit: { amount: 971.5 } });
    await prisma.store.update({ where: { id: storeId }, data: { getsVatBack: false } });
    const { total } = await money.read(storeId, march);
    // The payment company's fee keeps its VAT as before; only the 14 of the ad bill is new.
    expect(total).toMatchObject({ adSpend: { amount: 100 }, adVat: { amount: 14 }, netProfit: { amount: 957.5 } });
    const statement = await pnl.read(storeId, { month: '2026-03' });
    expect(statement.lines.find((l) => l.key === 'adVat')).toMatchObject({ label: 'VAT on ad bills', amount: 14 });
    expect(statement.lines.find((l) => l.key === 'netProfit')!.amount).toBe(957.5);
    const day = await pnl.months(storeId, profitAndLossMonthsQuerySchema.parse({}));
    expect(day.lines.find((l) => l.key === 'adVat')!.cells.at(-1)!.amount).toBe(14);
    expect(await money.adBills(storeId, { from: '2026-03-01', to: '2026-03-20' })).toEqual([{ provider: 'META', spend: 100, complete: true }]);
  });
});

describeDatabase('a store with a courier', () => {
  it('counts an order in the month it arrives, however long ago it was placed, and lists the ones on their way', async () => {
    const s = await shop('2025-09-01');
    const old = await s.order('#old', '2025-10-01', 1, 200, 0);
    await s.leg(old, 'FORWARD', 'DELIVERED', '2026-03-03', 70, 0);
    const late = await s.order('#late', '2026-02-25', 1, 300, 0);
    await s.leg(late, 'FORWARD', 'DELIVERED', '2026-03-02', 70, 0);
    const moving = await s.order('#moving', '2026-03-10', 1, 400, 0);
    await s.leg(moving, 'FORWARD', 'IN_TRANSIT', '2026-03-11', null, null);
    await s.order('#no parcel', '2026-03-12', 1, 500, 0, { fulfilled: true });
    const { money, pnl } = services();
    const read = await money.read(s.storeId, march);
    expect(read.total.revenue.netRevenue.amount).toBe(500);
    // A parcel without a fee yet does not make the delivered orders Unknown.
    expect(read.total.netProfit.amount).toBe(160);
    expect(read.revenueBasis.pendingDelivery).toEqual({ orders: 2, netRevenue: 900, unknownOrders: 0 });
    const february = await pnl.read(s.storeId, { month: '2026-02' });
    expect(february.lines.find((l) => l.key === 'netSales')!.amount).toBe(0);
    expect(february.revenue.pending).toMatchObject({ orders: 0 });
    expect((await pnl.read(s.storeId, { month: '2026-03' })).revenue.pending).toMatchObject({ orders: 2 });
    expect((await money.saleIds(s.storeId, march.from, march.to, 'Africa/Cairo'))!.sort()).toEqual([old, late].sort());
    // Asked for, the old way of counting is still there.
    expect((await money.read(s.storeId, { ...march, basis: 'ORDER_PLACED' })).total.revenue.netRevenue.amount).toBe(900);
  });

  it('keeps orders from before the courier as they were, until the courier says otherwise (REV-02)', async () => {
    const s = await shop('2026-03-10');
    const kept = await s.order('#kept', '2026-03-04', 1, 200, 30, { fulfilled: false });
    const moving = await s.order('#moving', '2026-03-05', 1, 300, 30);
    await s.leg(moving, 'FORWARD', 'IN_TRANSIT', '2026-03-11', null, null);
    const refused = await s.order('#refused', '2026-03-06', 1, 400, 30);
    await s.leg(refused, 'FORWARD', 'RETURNED', '2026-03-12', 70, 0);
    const { money } = services();
    const read = await money.read(s.storeId, march);
    expect(read.total.revenue.netRevenue.amount).toBe(500);
    // Shipping of an order from before the courier stays what the customer paid.
    expect(read.total.costs.shippingCost.amount).toBe(90);
    expect(read.revenueBasis).toMatchObject({ deliveredBy: 'ASSUMED', pendingDelivery: { orders: 0 }, counted: { assumed: 2, notDelivered: 1 } });
    expect((await money.saleIds(s.storeId, march.from, march.to, 'Africa/Cairo'))!.sort()).toEqual([kept, moving].sort());
  });

  it('still counts the trip of a refused order that was cancelled in Shopify afterwards', async () => {
    const s = await shop('2026-03-01');
    const refused = await s.order('#refused', '2026-03-05', 1, 300, 0, { cancelled: true });
    await s.leg(refused, 'FORWARD', 'RETURNED', '2026-03-08', 70, 0);
    const moving = await s.order('#cancelled, moving', '2026-03-05', 1, 300, 0, { cancelled: true });
    await s.leg(moving, 'FORWARD', 'IN_TRANSIT', '2026-03-08', 70, 0);
    await s.order('#cancelled, never sent', '2026-03-05', 1, 300, 0, { cancelled: true });
    const read = await services().money.read(s.storeId, march);
    expect(read.total).toMatchObject({ orders: 0, revenue: { netRevenue: { amount: 0 } }, costs: { cogs: { amount: 0 }, shippingCost: { amount: 70 } }, netProfit: { amount: -70 } });
    expect(read.orders).toMatchObject({ counted: 0, cancelled: 2 });
    expect(read.revenueBasis.pendingDelivery).toMatchObject({ orders: 0 });
  });

  it('leaves refused orders and orders on their way out of customers', async () => {
    const s = await shop('2026-03-01');
    for (const [name, status] of [['#delivered', 'DELIVERED'], ['#refused', 'RETURNED'], ['#moving', 'IN_TRANSIT']] as const) await s.leg(await s.order(name, '2026-03-05', 1, 300, 0), 'FORWARD', status, '2026-03-08', 70, 0);
    const read = await services().customers.read(s.storeId, { from: '2026-03-01', to: '2026-03-20', days: 20, compare: false } as never);
    expect(read.identity.orders).toBe(1);
    expect(read.courier.mode).toBe('COURIER_CONFIRMED');
    expect(read.dataQuality).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'PENDING_DELIVERY', count: 1 }), expect.objectContaining({ code: 'ORDERS_NOT_DELIVERED', count: 1 })]));
  });

  it('counts as before when the store is switched off', async () => {
    const s = await shop('2026-03-01');
    await s.leg(await s.order('#refused', '2026-03-05', 1, 300, 40), 'FORWARD', 'RETURNED', '2026-03-08', 70, 0);
    await prisma.storeFeatureFlag.create({ data: { storeId: s.storeId, key: 'courier-profit', enabled: false } });
    const read = await services().money.read(s.storeId, march);
    expect(read.revenueBasis.applied).toBe('ORDER_PLACED');
    expect(read.total).toMatchObject({ revenue: { netRevenue: { amount: 300 } }, costs: { shippingCost: { amount: 40 } } });
  });
});

describeDatabase('product profit while parcels are on their way', () => {
  it('counts the order from before the courier, waits for the one on its way, and says a product with none counted earned 0', async () => {
    const s = await shop('2026-03-10');
    await s.order('#1', '2026-03-05', 2, 250, 0);
    await s.leg(await s.order('#2', '2026-03-12', 3, 250, 0), 'FORWARD', 'IN_TRANSIT', '2026-03-13', null, null);
    await s.order('#3', '2026-03-13', 1, 250, 0, { fulfilled: false });
    const { list, report } = await products(s.storeId, services().money);
    expect(list.items[0]!.current).toMatchObject({ soldUnits: 6, netUnits: 2, netProductRevenue: 500, contributionBeforeAds: 300, delivery: { countedUnits: 2, waitingUnits: 4, notDeliveredUnits: 0 } });
    expect(list.totals.current).toMatchObject({ netUnits: 2, netProductRevenue: 500, contributionBeforeAds: 300, delivery: { countedUnits: 2, waitingUnits: 4, notDeliveredUnits: 0 } });
    expect(report.products[0]).toMatchObject({ unitsSold: 6, netRevenue: 500, delivery: { countedUnits: 2, waitingUnits: 4, notDeliveredUnits: 0 } });
  });

  it('a product with nothing delivered yet has a known 0, not a missing cost', async () => {
    const s = await shop('2026-03-10');
    await s.leg(await s.order('#1', '2026-03-12', 3, 250, 0), 'FORWARD', 'IN_TRANSIT', '2026-03-13', null, null);
    const { list } = await products(s.storeId, services().money);
    expect(list.items[0]!.current).toMatchObject({ soldUnits: 3, netUnits: 0, netProductRevenue: 0, contributionBeforeAds: 0, unknownReasons: {} });
    expect(list.totals.current).toMatchObject({ contributionBeforeAds: 0 });
  });

  it('puts the money in the period the parcel was delivered in, as Money does, and the units in the one they were ordered in', async () => {
    const s = await shop('2026-01-01');
    await s.leg(await s.order('#1', '2026-02-20', 2, 250, 0), 'FORWARD', 'DELIVERED', '2026-03-03', 70, 0);
    await s.leg(await s.order('#2', '2026-02-25', 1, 250, 0), 'FORWARD', 'RETURNED', '2026-03-04', 70, 0);
    await s.order('#3', '2026-02-10', 1, 250, 0, { cancelled: true });
    const { money } = services();
    const { list, report } = await products(s.storeId, money);
    const { total } = await money.read(s.storeId, march);
    expect(total.revenue.netRevenue.amount).toBe(500);
    expect(list.items[0]!.current).toMatchObject({ soldUnits: 0, netUnits: 2, netProductRevenue: 500, contributionBeforeAds: 300, delivery: { countedUnits: 2, waitingUnits: 0, notDeliveredUnits: 1 } });
    // February ordered 3 units and has none of the money.
    expect(list.items[0]!.comparison).toMatchObject({ soldUnits: 3, netUnits: 0, netProductRevenue: 0, contributionBeforeAds: 0 });
    expect(report.products[0]).toMatchObject({ unitsSold: 0, netRevenue: 500, netCogs: 200, delivery: { countedUnits: 2, waitingUnits: 0, notDeliveredUnits: 1 } });
  });
});

describeDatabase('a period before that is only partly known', () => {
  it('is compared, with a note from which day the orders are known; two quiet first days are no reason for one', async () => {
    const s = await shop(null);
    await s.order('#now', '2026-03-25', 2, 250, 0);
    await s.order('#first', '2026-03-14', 1, 250, 0);
    const read = () => services().money.read(s.storeId, { from: '2026-03-21', to: '2026-03-30', days: 10, compare: true, groupBy: 'month' as const });
    const partly = await read();
    expect(partly.comparison).toMatchObject({ range: { from: '2026-03-11', to: '2026-03-20' } });
    expect(partly.dataQuality).toContainEqual(expect.objectContaining({ code: 'COMPARISON_PARTLY_COVERED', date: '2026-03-14' }));
    await s.order('#earlier', '2026-03-13', 1, 250, 0);
    expect((await read()).dataQuality.map((q) => q.code)).not.toContain('COMPARISON_PARTLY_COVERED');
  });
});

describeDatabase('the same dates last year', () => {
  it('compares Money and customers with them, and never with a year Metrico has no orders of', async () => {
    const s = await shop(null);
    await s.order('#now', '2026-03-05', 2, 250, 0);
    await s.order('#before', '2026-02-15', 4, 250, 0);
    const { money, customers } = services();
    const range = { from: '2026-03-01', to: '2026-03-20', days: 20, compare: true, compareWith: 'year' as const };
    const read = () => money.read(s.storeId, { ...range, groupBy: 'month' });

    // The first order is from this February: last March is not known, so nothing is said to have risen from zero.
    const none = await read();
    expect(none.comparison).toBeNull();
    expect(none.dataQuality.map((q) => q.code)).toContain('COMPARISON_NOT_COVERED');
    expect(none.metrics.netRevenue).toMatchObject({ previous: null, change: null });
    expect(await customers.read(s.storeId, range)).toMatchObject({ previous: null, dataQuality: expect.arrayContaining([expect.objectContaining({ code: 'COMPARISON_NOT_COVERED' })]) });

    await s.order('#older', '2025-02-10', 1, 250, 0);
    await s.order('#last-year', '2025-03-07', 1, 250, 0);
    const year = await read();
    expect(year.comparison).toMatchObject({ range: { from: '2025-03-01', to: '2025-03-20' }, changes: { netRevenue: { absolute: 250, percent: 100 } } });
    expect(year.comparison!.why[0]).toBe('Net profit rose by 150 EGP against the same dates last year.');
    expect((await customers.read(s.storeId, range)).previous).toMatchObject({ range: { from: '2025-03-01', to: '2025-03-20' }, orders: 1 });

    // Left out, it is the days just before, as always.
    const before = await money.read(s.storeId, { ...range, compareWith: undefined, groupBy: 'month' });
    expect(before.comparison).toMatchObject({ range: { from: '2026-02-09', to: '2026-02-28' }, changes: { netRevenue: { absolute: -500 } } });
  });
});
