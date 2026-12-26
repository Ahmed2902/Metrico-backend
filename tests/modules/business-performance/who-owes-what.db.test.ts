import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CashForecastRepository } from '../../../src/modules/business-performance/cash-forecast.repository.js';
import { CashSettingsService } from '../../../src/modules/business-performance/cash-settings.service.js';
import { WhoOwesWhatService } from '../../../src/modules/business-performance/who-owes-what.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = () => new Date('2026-03-20T09:00:00Z');
const settings = new CashSettingsService(undefined, undefined, NOW);
const service = new WhoOwesWhatService(undefined, undefined, undefined, settings, undefined, undefined, undefined, undefined, undefined, NOW);

async function createStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Owed', myshopifyDomain: `owed-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  await prisma.paymentFeeRule.create({ data: { storeId: store.id, gatewayKey: 'paymob', displayName: 'Paymob', version: 1, percent: 2, fixedAmount: 0, currencyCode: 'EGP', effectiveFrom: new Date('2025-01-01') } });
  return store.id;
}
async function order(storeId: string, day: string, gatewayKey: string, status: string, over: Record<string, unknown> = {}) {
  const created = await prisma.order.create({ data: { storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: `#${day}`, shopifyCreatedAt: new Date(`${day}T10:00:00Z`), currencyCode: 'EGP', currentTotalAmount: 100, displayFinancialStatus: status, ...over } });
  await prisma.orderPaymentGateway.create({ data: { storeId, orderId: created.id, gatewayKey, gatewayName: gatewayKey === 'paymob' ? 'Paymob' : gatewayKey } });
  return created.id;
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.stockPurchase.deleteMany({ where: { storeId } });
    await prisma.paymentFeeRule.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('Who owes what with a real database', () => {
  it('reads payouts, unpaid orders however old, and bills, and keeps stores apart', async () => {
    const [storeId, other] = [await createStore(), await createStore()];
    await order(storeId, '2026-03-19', 'paymob', 'PAID');
    await order(storeId, '2026-03-10', 'paymob', 'PAID');
    await order(storeId, '2026-03-19', 'cash_on_delivery', 'PENDING');
    await order(storeId, '2025-06-01', 'bank_transfer', 'PENDING');
    await order(storeId, '2026-03-19', 'paymob', 'PAID', { isTest: true });
    await order(storeId, '2026-03-19', 'paymob', 'PAID', { cancelledAt: new Date('2026-03-19T12:00:00Z') });
    await order(other, '2026-03-19', 'paymob', 'PAID', { currentTotalAmount: 9999 });
    await prisma.stockPurchase.create({ data: { storeId, supplierName: 'Nile', status: 'RECEIVED', orderDate: '2026-03-01', currencyCode: 'EGP', payments: { create: [{ position: 0, label: 'BALANCE', dueDate: '2026-03-15', amount: 70 }] } } });

    // Nothing entered yet: what the courier and the company owe is Unknown, not 0.
    expect((await service.read(storeId)).owedToYou.payouts.map((p) => [p.key, p.amount, p.reason])).toEqual([['cod', null, 'PAYOUT_DAYS_NOT_SET'], ['paymob', null, 'PAYOUT_DAYS_NOT_SET']]);

    await settings.saveSettings(storeId, null, { codPayoutDelayDays: 7, cardPayoutDelayDays: 3 });
    const answer = await service.read(storeId);
    expect(answer.owedToYou.payouts.map((p) => [p.key, p.amount, p.amountAfterFees])).toEqual([['cod', 100, null], ['paymob', 100, 98]]);
    expect(answer.owedToYou.customers).toMatchObject({ amount: 100, orders: 1 });
    expect(answer.youOwe.suppliers).toMatchObject([{ name: 'Nile', amount: 70, lateAmount: 70 }]);
    expect(answer.totals).toEqual({ owedToYou: { amount: 300, knownAmount: 300 }, youOwe: { amount: 70, knownAmount: 70 }, net: 230 });
  });

  it('does not read cash on delivery orders as unpaid, though Shopify keeps them pending', async () => {
    const storeId = await createStore();
    for (const key of ['cash_on_delivery_cod', 'cod', 'bank_transfer']) await order(storeId, '2026-03-01', key, 'PENDING');
    const mixed = await order(storeId, '2026-03-02', 'paymob', 'PENDING');
    await prisma.orderPaymentGateway.create({ data: { storeId, orderId: mixed, gatewayKey: 'cod', gatewayName: 'COD' } });
    for (const isB2B of [true, false]) await prisma.order.create({ data: { storeId, shopifyOrderId: randomUUID(), name: `b2b ${isB2B}`, isB2B, shopifyCreatedAt: new Date('2026-03-03T10:00:00Z'), currencyCode: 'EGP', currentTotalAmount: 100, displayFinancialStatus: 'PENDING' } });
    const { rows } = await new CashForecastRepository().notPaid(storeId, 'EGP', ['PENDING']);
    expect(rows.map((row) => [row.name, row.gatewayKeys])).toEqual([['#2026-03-01', ['bank_transfer']], ['b2b true', []]]);
  });

  it('saves, moves and takes away a "paid up to" day, per store', async () => {
    const [storeId, other] = [await createStore(), await createStore()];
    await order(storeId, '2026-03-10', 'paymob', 'PAID');
    await order(other, '2026-03-10', 'paymob', 'PAID');
    await settings.saveSettings(storeId, null, { cardPayoutDelayDays: 3 });
    const paymob = (answer: Awaited<ReturnType<typeof service.read>>) => answer.owedToYou.payouts.find((p) => p.key === 'paymob');
    expect(paymob(await service.markPaidUpTo(storeId, null, { party: 'paymob', paidUpTo: '2026-03-09' }))).toMatchObject({ amount: 100, late: { amount: 100, orders: 1 } });
    expect(paymob(await service.markPaidUpTo(storeId, null, { party: 'paymob', paidUpTo: '2026-03-10' }))).toMatchObject({ amount: 0, late: { amount: 0, orders: 0 } });
    expect(await prisma.payoutMark.count({ where: { storeId } })).toBe(1);
    expect(await prisma.payoutMark.count({ where: { storeId: other } })).toBe(0);
    expect(paymob(await service.markPaidUpTo(storeId, null, { party: 'paymob', paidUpTo: null }))).toMatchObject({ basis: 'PAYOUT_DAYS', paidUpTo: null });
    expect(await prisma.payoutMark.count({ where: { storeId } })).toBe(0);
    await expect(prisma.payoutMark.create({ data: { storeId, party: 'cod', paidUpTo: 'soon' } })).rejects.toThrow();
  });
});
