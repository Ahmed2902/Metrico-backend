import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { UnifiedAdvertisingRepository } from '../../../src/modules/advertising/index.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';
import { ProfitAndLossService, profitAndLossMonthsQuerySchema, profitAndLossOrdersQuerySchema } from '../../../src/modules/business-performance/profit-and-loss.service.js';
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
    expect(orders.orders.map((o) => o.delivery).sort()).toEqual(has.courier ? ['DELIVERED', 'DELIVERED', 'NOT_DELIVERED'] : ['ASSUMED', 'ASSUMED', 'ASSUMED']);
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
