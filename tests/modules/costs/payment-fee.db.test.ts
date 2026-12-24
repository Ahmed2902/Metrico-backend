import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { PaymentFeeService } from '../../../src/modules/costs/payment-fee.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);

async function setup(scopes: string[] = []) {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: {
      shopifyShopId: `gid://shopify/Shop/${unique}`,
      name: 'Fees',
      myshopifyDomain: `fees-${unique}.myshopify.com`,
      currencyCode: 'EGP',
      ianaTimezone: 'Africa/Cairo',
      shopifyConnection: { create: { status: 'ACTIVE', accessTokenCiphertext: 'x', scopes, apiVersion: '2026-07' } },
    },
  });
  storeIds.push(store.id);
  return store.id;
}
const order = (storeId: string, at: string, total = 1000) =>
  prisma.order.create({
    data: { storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#1', shopifyCreatedAt: d(at), currencyCode: 'EGP', currentTotalAmount: total },
  });

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.paymentFeeActual.deleteMany({ where: { storeId } });
    await prisma.orderPaymentGateway.deleteMany({ where: { storeId } });
    await prisma.refund.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.paymentFeeRule.deleteMany({ where: { storeId } });
    await prisma.shopifyConnection.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('payment fees with a real database (AHM-181)', () => {
  const service = (now = '2026-03-12') => new PaymentFeeService(undefined, () => d(now));

  it('records actual Shopify Payments fees once per Shopify record and matches them exactly', async () => {
    const storeId = await setup();
    const o = await order(storeId, '2026-03-10');
    await service().recordOrderGateways(storeId, o.id, [{ gatewayName: 'shopify_payments' }]);
    const records = [
      { orderId: o.id, sourceId: 'gid://shopify/ShopifyPaymentsBalanceTransaction/1', feeAmount: 32.55, currencyCode: 'EGP', occurredAt: d('2026-03-11') },
      { orderId: o.id, sourceId: 'gid://shopify/ShopifyPaymentsBalanceTransaction/2', feeAmount: -5.1, currencyCode: 'EGP', occurredAt: d('2026-03-12') },
    ];
    await service().recordActualFees(storeId, records);
    await service().recordActualFees(storeId, records); // a repeated sync must not double count
    expect(await prisma.paymentFeeActual.count({ where: { storeId } })).toBe(2);
    const fees = await service().orderFees(storeId, o.id);
    expect(fees.lines[0]).toMatchObject({ source: 'ACTUAL', amount: 27.45 });
    expect(fees.total).toBe(27.45);
  });

  it('counts a fee exactly where the sale counts: not on a cancelled or test order, and on a pending one', async () => {
    const storeId = await setup();
    await service().setRule(storeId, null, { gatewayName: 'Paymob', percent: 2, fixedAmount: 1, effectiveFrom: d('2026-01-01') });
    const [pending, cancelled, test] = [await order(storeId, '2026-03-10'), await order(storeId, '2026-03-10'), await order(storeId, '2026-03-10')];
    await prisma.order.update({ where: { id: pending.id }, data: { displayFinancialStatus: 'PENDING' } });
    await prisma.order.update({ where: { id: cancelled.id }, data: { cancelledAt: d('2026-03-11'), displayFinancialStatus: 'VOIDED' } });
    await prisma.order.update({ where: { id: test.id }, data: { isTest: true } });
    for (const o of [pending, cancelled, test]) await service().recordOrderGateways(storeId, o.id, [{ gatewayName: 'Paymob' }]);
    // Only the pending order is a sale: 1,000 x 2% + 1 = 21.
    expect(await service().summary(storeId, { days: 28 })).toMatchObject({ orders: 1, estimated: 21, total: 21 });
  });

  it('an order on a gateway with no rule is Unknown and shows in Data quality, not as 0', async () => {
    const storeId = await setup();
    const o = await order(storeId, '2026-03-10');
    await service().recordOrderGateways(storeId, o.id, [{ gatewayName: 'Fawry' }]);
    const s = await service().summary(storeId, { days: 28 });
    expect(s).toMatchObject({ orders: 1, unknownOrders: 1, total: null, estimated: 0, actual: 0 });
    expect(s.dataQuality).toEqual([expect.objectContaining({ code: 'GATEWAY_WITHOUT_FEE_RULE', gatewayKey: 'fawry', orders: 1 })]);
    const gateways = await service().gateways(storeId, { days: 28 });
    expect(gateways.gateways).toEqual([expect.objectContaining({ gatewayKey: 'fawry', orders: 1, hasRule: false })]);
  });

  it('estimates from a rule, charges the original total (current plus refunded), and versions rules by effective date', async () => {
    const storeId = await setup();
    const early = await order(storeId, '2026-02-10', 800);
    await prisma.refund.create({ data: { orderId: early.id, shopifyRefundId: randomUUID(), totalRefunded: 200, currencyCode: 'EGP' } });
    const late = await order(storeId, '2026-03-10', 1000);
    for (const o of [early, late]) await service().recordOrderGateways(storeId, o.id, [{ gatewayName: 'Paymob' }]);
    await service('2026-01-01').setRule(storeId, null, { gatewayName: 'Paymob', percent: 2, fixedAmount: 0, effectiveFrom: d('2026-01-01') });
    await service('2026-03-01').setRule(storeId, null, { gatewayName: 'Paymob', percent: 3, fixedAmount: 1, effectiveFrom: d('2026-03-01') });
    expect((await service().orderFees(storeId, early.id)).lines[0]).toMatchObject({ source: 'ESTIMATED', amount: 20, basis: { base: 1000, ruleVersion: 1 } });
    expect((await service().orderFees(storeId, late.id)).lines[0]).toMatchObject({ source: 'ESTIMATED', amount: 31, basis: { ruleVersion: 2 } });
    const history = await service().ruleHistory(storeId, 'paymob');
    expect(history.map((h) => h.version)).toEqual([1, 2]);
    expect(history[0]!.effectiveUntil).toEqual(d('2026-03-01'));
  });

  it('flags Shopify Payments orders that fell back to an estimate and asks to approve the scope', async () => {
    const storeId = await setup();
    const o = await order(storeId, '2026-03-10');
    await service().recordOrderGateways(storeId, o.id, [{ gatewayName: 'shopify_payments' }]);
    await service().setRule(storeId, null, { gatewayName: 'shopify_payments', percent: 2, fixedAmount: 0, effectiveFrom: d('2026-01-01') });
    const s = await service().summary(storeId, { days: 28 });
    expect(s).toMatchObject({ shopifyPaymentsActualAccess: false, fallbackOrders: 1, estimated: 20 });
    expect(s.dataQuality[0]).toMatchObject({ code: 'SHOPIFY_PAYMENTS_FEES_ESTIMATED' });
    expect(s.dataQuality[0]!.message).toContain('Approve');

    const approved = await setup(['read_orders', 'read_shopify_payments_payouts']);
    const o2 = await order(approved, '2026-03-10');
    await service().recordOrderGateways(approved, o2.id, [{ gatewayName: 'shopify_payments' }]);
    await service().setRule(approved, null, { gatewayName: 'shopify_payments', percent: 2, fixedAmount: 0, effectiveFrom: d('2026-01-01') });
    const s2 = await service().summary(approved, { days: 28 });
    expect(s2.shopifyPaymentsActualAccess).toBe(true);
    expect(s2.dataQuality[0]!.message).toContain('have not synced');
  });

  it('refuses a rule that starts before the current one and an unknown order', async () => {
    const storeId = await setup();
    await service().setRule(storeId, null, { gatewayName: 'Paymob', percent: 2, fixedAmount: 0, effectiveFrom: d('2026-03-01') });
    await expect(service().setRule(storeId, null, { gatewayName: 'paymob', percent: 3, fixedAmount: 0, effectiveFrom: d('2026-02-01') })).rejects.toMatchObject({
      code: 'FEE_RULE_VERSION_ORDER',
    });
    await expect(service().recordOrderGateways(storeId, randomUUID(), [{ gatewayName: 'x' }])).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
  });

  it('keeps one store from seeing or writing against another store order', async () => {
    const a = await setup();
    const b = await setup();
    const o = await order(a, '2026-03-10');
    await expect(service().orderFees(b, o.id)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
    await expect(
      service().recordActualFees(b, [{ orderId: o.id, sourceId: 's', feeAmount: 1, currencyCode: 'EGP', occurredAt: d('2026-03-11') }]),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
  });
});
