import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { addDateDays } from '../../../src/lib/store-dates.js';
import { prisma } from '../../../src/lib/prisma.js';
import { CashForecastService } from '../../../src/modules/business-performance/cash-forecast.service.js';
import { CashSettingsService } from '../../../src/modules/business-performance/cash-settings.service.js';
import { MoneyService } from '../../../src/modules/business-performance/money.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const TODAY = '2026-03-10';
const NOW = () => new Date(`${TODAY}T09:00:00.000Z`);
const settings = new CashSettingsService(undefined, undefined, NOW);
const noAds = { dailySpend: async () => ({ channels: [], blocked: null, days: [], connectedProviders: [], accountCount: 0 }) } as never;
const service = new CashForecastService(undefined, undefined, settings, new MoneyService(undefined, undefined, undefined, undefined, undefined, noAds, NOW), undefined, undefined, undefined, undefined, NOW);
const read = (storeId: string) => service.read(storeId, { weeks: 4, includeSuggested: false, adSpendChangePercent: 0 });

async function createStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Cash', myshopifyDomain: `cash-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  for (const gatewayKey of ['paymob', 'cash_on_delivery']) await prisma.paymentFeeRule.create({ data: { storeId: store.id, gatewayKey, displayName: gatewayKey, version: 1, percent: 2, fixedAmount: 0, currencyCode: 'EGP', effectiveFrom: new Date('2025-01-01T00:00:00Z') } });
  return store.id;
}
/** 100 with 8 of shipping: costs are 8 (the default shipping source) + 2% = 10. */
async function createOrder(storeId: string, date: string, gatewayKey: string | null, over: Record<string, unknown> = {}) {
  const order = await prisma.order.create({
    data: { storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: new Date(`${date}T10:00:00Z`), currencyCode: 'EGP', currentTotalAmount: 100, currentShippingAmount: 8, displayFinancialStatus: gatewayKey === 'paymob' ? 'PAID' : 'PENDING', ...over },
  });
  if (gatewayKey) await prisma.orderPaymentGateway.create({ data: { storeId, orderId: order.id, gatewayKey, gatewayName: gatewayKey } });
  return order.id;
}
const daily = async (storeId: string, gatewayKey: string, each?: (orderId: string, date: string, i: number) => Promise<unknown>, days = 28) => {
  for (let i = 0; i < days; i += 1) {
    const date = addDateDays(TODAY, i - days);
    const id = await createOrder(storeId, date, gatewayKey);
    if (each) await each(id, date, i);
  }
};

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.refund.deleteMany({ where: { order: { storeId } } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.stockPurchase.deleteMany({ where: { storeId } });
      await tx.paymentFeeRule.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

describeDatabase('Cash forecast with a real database', () => {
  it('keeps balances append-only and picks the latest date, then the latest saved', async () => {
    const [storeId, other] = [await createStore(), await createStore()];
    await settings.addBalance(storeId, null, { amount: 100, asOfDate: '2026-03-09', note: null });
    await settings.addBalance(storeId, null, { amount: 250.123456, asOfDate: '2026-03-09', note: 'corrected' });
    await settings.addBalance(storeId, null, { amount: 999, asOfDate: '2026-03-01', note: null });
    expect((await settings.balances(storeId)).items.map((b) => b.amount)).toEqual([250.12, 100, 999]);
    expect((await settings.current(storeId))!.amount).toBe(250.12);
    // Answers are in cents; the database keeps what was entered, to six decimals.
    expect((await prisma.cashBalance.findMany({ where: { storeId }, orderBy: { amount: 'asc' } })).map((b) => Number(b.amount))).toEqual([100, 250.123456, 999]);
    expect((await settings.balances(other)).items).toEqual([]);
    const [row] = await prisma.cashBalance.findMany({ where: { storeId } });
    await expect(prisma.cashBalance.update({ where: { id: row!.id }, data: { amount: 1 } })).rejects.toThrow(/append-only/);
    await expect(prisma.cashBalance.delete({ where: { id: row!.id } })).rejects.toThrow(/append-only/);
  });

  it('saves settings one at a time, and the database refuses what the API refuses', async () => {
    const storeId = await createStore();
    await settings.saveSettings(storeId, null, { codPayoutDelayDays: 7 });
    await settings.saveSettings(storeId, null, { lowCashLevel: 500 });
    expect(await settings.saveSettings(storeId, null, { cardPayoutDelayDays: 2 })).toEqual({ codPayoutDelayDays: 7, cardPayoutDelayDays: 2, lowCashLevel: 500 });
    expect(await settings.saveSettings(storeId, null, { codPayoutDelayDays: null })).toMatchObject({ codPayoutDelayDays: null, cardPayoutDelayDays: 2 });
    for (const data of [{ codPayoutDelayDays: 61 }, { cardPayoutDelayDays: -1 }, { lowCashLevel: -1 }]) await expect(prisma.cashSettings.update({ where: { storeId }, data }), JSON.stringify(data)).rejects.toThrow();
  });

  it('has row-level security on both tables', async () => {
    const rows = await prisma.$queryRaw<Array<{ relname: string; relrowsecurity: boolean }>>`SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('CashSettings', 'CashBalance') AND relkind = 'r'`;
    expect(rows.map((r) => r.relrowsecurity)).toEqual([true, true]);
  });

  it('without a courier: card payouts, one refund, a supplier payment, and nothing of another store or a cancelled order', async () => {
    const [storeId, other] = [await createStore(), await createStore()];
    await createOrder(storeId, '2025-06-01', 'paymob');
    await daily(storeId, 'paymob');
    await createOrder(storeId, '2026-03-09', 'paymob', { cancelledAt: new Date('2026-03-09T12:00:00Z') });
    await createOrder(storeId, '2026-03-09', 'paymob', { isTest: true });
    await createOrder(storeId, '2026-03-09', 'paymob', { currencyCode: 'USD' });
    await createOrder(other, '2026-03-09', 'paymob', { currentTotalAmount: 99999 });
    // A refund of 56 paid back today-7 on the old order: 56 / 28 days = 2 a day on average, all on Tuesdays: 14 a week.
    const old = await prisma.order.findFirstOrThrow({ where: { storeId }, orderBy: { shopifyCreatedAt: 'asc' } });
    const refund = await prisma.refund.create({ data: { orderId: old.id, shopifyRefundId: randomUUID(), totalRefunded: 56 } });
    await prisma.refundTransaction.createMany({ data: [{ refundId: refund.id, shopifyTransactionId: randomUUID(), kind: 'REFUND', status: 'SUCCESS', amount: 56, currencyCode: 'EGP', processedAt: new Date('2026-03-03T10:00:00Z') }, { refundId: refund.id, shopifyTransactionId: randomUUID(), kind: 'REFUND', status: 'FAILURE', amount: 1000, currencyCode: 'EGP', processedAt: new Date('2026-03-03T10:00:00Z') }] });
    for (const status of ['ORDERED', 'CANCELLED'] as const)
      await prisma.stockPurchase.create({ data: { storeId, status, orderDate: '2026-03-01', currencyCode: 'EGP', lines: { create: [] }, payments: { create: [{ position: 0, label: 'BALANCE', dueDate: '2026-03-18', amount: 300, store: { connect: { id: storeId } } }] } } });
    await settings.addBalance(storeId, null, { amount: 1000, asOfDate: TODAY, note: null });
    await settings.saveSettings(storeId, null, { cardPayoutDelayDays: 2 });

    const answer = await read(storeId);
    // Week 1: 4 payouts of 100 (10, 11, 13, 14 March), 10 of costs each. Then 7 a week. Refunds 14 each Tuesday. Stock 300 on 18 March.
    expect(answer.weeks.map((w) => w.in.card)).toEqual([400, 700, 700, 700]);
    expect(answer.weeks.map((w) => w.out.shippingAndFees)).toEqual([40, 70, 70, 70]);
    expect(answer.weeks.map((w) => w.out.refunds)).toEqual([0, 14, 14, 14]);
    expect(answer.weeks.map((w) => w.out.stock)).toEqual([0, 300, 0, 0]);
    expect(answer.weeks.map((w) => w.closing)).toEqual([1360, 1676, 2292, 2908]);
    expect(answer.courier).toEqual({ connected: false, note: 'Sales are assumed at order creation.' });
    expect((await read(other)).weeks[0]!.opening).toBeNull();
  });

  it('with a courier: the store’s own delivery rate, parcels still on the way, and the courier’s delivery days', async () => {
    const storeId = await createStore();
    const connection = await prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', credentialCiphertext: 'x', createdAt: new Date('2025-06-01T00:00:00Z') } });
    // 74 days of one order a day, each delivered or refused 2 days later; every fifth one refused. The last two are on the way.
    await daily(storeId, 'cash_on_delivery', async (orderId, date, i) => {
      const closed = addDateDays(date, 2) < TODAY;
      const status = !closed ? ('IN_TRANSIT' as const) : i % 5 === 4 ? ('RETURNED' as const) : ('DELIVERED' as const);
      await prisma.courierShipment.create({ data: { storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status, statusOccurredAt: new Date(`${closed ? addDateDays(date, 2) : date}T10:00:00Z`), codAmount: 100, currencyCode: 'EGP', shippingFeeAmount: 8, codFeeAmount: 2, linkedOrderId: orderId } });
    }, 74);
    await settings.addBalance(storeId, null, { amount: 0, asOfDate: TODAY, note: null });
    await settings.saveSettings(storeId, null, { codPayoutDelayDays: 3 });
    const answer = await read(storeId);
    expect(answer.courier).toEqual({ connected: true });
    expect(answer.assumptions.find((a) => a.key === 'delivery_rate')?.text).toMatch(/^80% of cash on delivery orders are expected to be delivered and paid, 2 days after the order/);
    // From the third week on only the pace: 7 orders x 100 x 80%, and 7 x 10 of costs (8 shipping + 2 collection fee).
    expect(answer.weeks.slice(2).map((w) => [w.in.cod, w.out.shippingAndFees])).toEqual([[560, 70], [560, 70]]);
    expect(answer.weeks.map((w) => w.in.card)).toEqual([0, 0, 0, 0]);
  });

  it('an order whose payment method nobody knows leaves both lines unknown', async () => {
    const storeId = await createStore();
    await createOrder(storeId, '2025-06-01', 'paymob');
    await createOrder(storeId, '2026-03-05', null);
    await settings.saveSettings(storeId, null, { cardPayoutDelayDays: 2, codPayoutDelayDays: 2 });
    const answer = await read(storeId);
    expect(answer.weeks[0]!.in).toEqual({ cod: null, card: null, total: null });
    expect(answer.missing.map((m) => m.key)).toContain('payment_method');
  });

  it('moves an older balance by payments made since, also on a purchase that is now fully paid', async () => {
    const storeId = await createStore();
    await prisma.stockPurchase.create({ data: { storeId, status: 'RECEIVED', orderDate: '2026-02-01', receivedDate: '2026-03-01', currencyCode: 'EGP', payments: { create: [{ position: 0, label: 'BALANCE', dueDate: '2026-03-06', amount: 1200, paidDate: '2026-03-08', store: { connect: { id: storeId } } }] } } });
    await settings.addBalance(storeId, null, { amount: 5000, asOfDate: '2026-03-05', note: null });
    expect((await read(storeId)).weeks[0]!.opening).toBe(3800);
    await settings.addBalance(storeId, null, { amount: 4000, asOfDate: '2026-03-08', note: null });
    expect((await read(storeId)).weeks[0]!.opening).toBe(4000);
  });

  it('takes a deposit off the balance also when its purchase was cancelled later, and never expects the rest', async () => {
    const storeId = await createStore();
    // 10,000 on Monday 9 March, 3,000 paid on Tuesday 10 March (today here), then cancelled: 7,000, and the 7,000 of 18 March is not owed.
    const parts = [{ position: 0, label: 'DEPOSIT' as const, dueDate: TODAY, amount: 3000, paidDate: TODAY }, { position: 1, label: 'BALANCE' as const, dueDate: '2026-03-18', amount: 7000 }];
    await prisma.stockPurchase.create({ data: { storeId, status: 'CANCELLED', orderDate: TODAY, currencyCode: 'EGP', payments: { create: parts.map((p) => ({ ...p, store: { connect: { id: storeId } } })) } } });
    await settings.addBalance(storeId, null, { amount: 10000, asOfDate: '2026-03-09', note: null });
    const answer = await read(storeId);
    expect(answer.weeks[0]!.opening).toBe(7000);
    expect(answer.weeks.map((w) => w.out.stock)).toEqual([0, 0, 0, 0]);
  });
});
