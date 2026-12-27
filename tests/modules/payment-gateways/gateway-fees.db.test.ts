import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { VatService } from '../../../src/modules/business-performance/vat.service.js';
import { PaymentFeeRepository } from '../../../src/modules/costs/payment-fee.repository.js';
import { encryptSecret } from '../../../src/modules/integrations/index.js';
import { GatewayFeesService } from '../../../src/modules/payment-gateways/gateway-fees.service.js';
import { PaymentGatewayRepository } from '../../../src/modules/payment-gateways/payment-gateway.repository.js';
import { PaymobApiError } from '../../../src/modules/payment-gateways/paymob.client.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const now = new Date('2026-03-20T09:00:00Z');
const repository = new PaymentGatewayRepository();
const vat = new VatService(undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => now);
const fee = { feeAmount: 2.85, feeVatAmount: 0.35, settledAmount: 97.15 };

async function setup(provider: 'PAYMOB' | 'KASHIER' = 'PAYMOB') {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Card', myshopifyDomain: `card-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const connection = await prisma.paymentGatewayConnection.create({ data: { storeId: store.id, provider, credentialCiphertext: 'x', webhookToken: unique, apiKeyCiphertext: encryptSecret('api-key-1') } });
  const payment = async (id: string, data: object = {}) => {
    const order = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `${unique}-${id}`, name: id, currencyCode: 'EGP', shopifyCreatedAt: new Date('2026-03-10T10:00:00Z') } });
    return prisma.paymentGatewayTransaction.create({ data: { storeId: store.id, connectionId: connection.id, provider, providerTransactionId: id, status: 'PAID', kind: 'TRANSACTION', amount: 100, currencyCode: 'EGP', occurredAt: new Date('2026-03-10T10:00:00Z'), matchStatus: 'MATCHED', orderId: order.id, ...data } });
  };
  const read = (id: string) => prisma.paymentGatewayTransaction.findFirstOrThrow({ where: { storeId: store.id, providerTransactionId: id } });
  // Only this store, so the run does not depend on what else is in the database.
  const only = Object.assign(Object.create(repository) as PaymentGatewayRepository, { connectionsWithApiKey: async () => (await repository.connectionsWithApiKey()).filter((c) => c.id === connection.id) });
  const run = (transactionFee: (token: string, id: string) => Promise<unknown>, token = vi.fn(async () => 'tok'), at = now) => new GatewayFeesService(only, { token, transactionFee } as never, () => at).readAll();
  return { storeId: store.id, connection, payment, read, run };
}
afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.paymentGatewayTransaction.deleteMany({ where: { storeId } });
    await prisma.paymentGatewayConnection.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('payment company fees', () => {
  it('saves fee, VAT, payout and payout day apart, and asks once a day until the payout', async () => {
    const { payment, read, run } = await setup();
    await payment('1');
    await payment('failed', { status: 'FAILED' });
    const answer = vi.fn(async (): Promise<unknown> => ({ amount: 100, currencyCode: 'EGP', fee, settledAt: null }));
    await run(answer);
    expect(answer.mock.calls).toEqual([['tok', '1']]);
    const row = await read('1');
    expect([row.feeAmount, row.feeVatAmount, row.settledAmount].map(Number)).toEqual([2.85, 0.35, 97.15]);
    expect(row.settledAt).toBeNull();
    await run(answer);
    expect(answer).toHaveBeenCalledTimes(1);
    const later = new Date(now.getTime() + 2 * 86_400_000);
    // Without the fee this time: what is known stays.
    answer.mockResolvedValue({ amount: 100, currencyCode: 'EGP', fee: null, settledAt: later });
    await run(answer, undefined, later);
    expect(await read('1')).toMatchObject({ settledAt: later });
    expect(Number((await read('1')).feeAmount)).toBe(2.85);
    await run(answer, undefined, new Date(later.getTime() + 2 * 86_400_000));
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('refuses figures about another amount, goes on after one bad payment, and stops with a refused key', async () => {
    const { payment, read, run, connection } = await setup();
    await payment('other');
    await payment('gone');
    await payment('good');
    await run(async (_token, id) => {
      if (id === 'gone') throw new PaymobApiError('NOT_FOUND');
      return { amount: id === 'other' ? 50 : 100, currencyCode: 'EGP', fee, settledAt: null };
    });
    expect([await read('other'), await read('gone')].map((r) => [r.feeAmount, r.feeCheckedAt])).toEqual([[null, now], [null, now]]);
    expect(Number((await read('good')).feeAmount)).toBe(2.85);

    await payment('next');
    const refused = vi.fn(async (): Promise<string> => { throw new PaymobApiError('INVALID_KEY'); });
    await run(vi.fn(), refused);
    await run(vi.fn(), refused);
    expect(refused).toHaveBeenCalledTimes(1);
    expect((await prisma.paymentGatewayConnection.findUniqueOrThrow({ where: { id: connection.id } })).apiKeyRejectedAt).toEqual(now);
  });

  it('takes the VAT out of the cost only when the business gets it back', async () => {
    const { storeId, payment } = await setup();
    const { orderId } = await payment('1', fee);
    const cost = async () => (await new PaymentFeeRepository().gatewayFeesByOrder(storeId, [orderId!])).get(orderId!)![0]!.fee;
    expect(await cost()).toBe(2.85);
    await prisma.store.update({ where: { id: storeId }, data: { getsVatBack: true } });
    expect(await cost()).toBe(2.5);
    await prisma.store.update({ where: { id: storeId }, data: { getsVatBack: false } });
    expect(await cost()).toBe(2.85);
  });

  it('shows the fees on the VAT page, and leaves them out when the invoice of the company is there', async () => {
    const { storeId, payment } = await setup('KASHIER');
    await payment('1', fee);
    await payment('2', { ...fee, feeVatAmount: null });
    await payment('3');
    await payment('unmatched', { ...fee, matchStatus: 'UNMATCHED' });
    let paid = (await vat.read(storeId, {})).paid;
    expect(paid).toMatchObject({ amount: null, knownAmount: 0.35, missing: ['NOT_SAID'], notIncluded: ['AD_PLATFORMS', 'COURIER', 'CUSTOMS'] });
    expect(paid.fees.items).toEqual([expect.objectContaining({ source: 'PAYMENT_COMPANY', id: 'KASHIER', name: 'Kashier', bills: 3, unknownBills: 2, amount: 5.7, vat: 0.35, missing: 'NOT_SAID', canSay: false })]);
    await prisma.paymentGatewayTransaction.updateMany({ where: { storeId, providerTransactionId: '2' }, data: { feeVatAmount: 0.35 } });
    expect((await vat.read(storeId, {})).paid.fees.items[0]).toMatchObject({ vat: 0.7, unknownBills: 1, missing: 'FEE_NOT_KNOWN' });

    const { invoice } = await vat.addInvoice(storeId, null, { date: '2026-03-15', name: 'Kashier March', vatAmount: 1.05 });
    expect(invoice.covers).toBe('KASHIER');
    paid = (await vat.read(storeId, {})).paid;
    expect(paid).toMatchObject({ amount: 1.05, fees: { items: [] } });
    // An invoice that is about something else leaves the fees in.
    await vat.removeInvoice(storeId, null, invoice.id);
    await vat.addInvoice(storeId, null, { date: '2026-03-15', name: 'Kashier card machine', vatAmount: 1, covers: null });
    expect((await vat.read(storeId, {})).paid.knownAmount).toBe(1.7);
  });

  it('shows the courier fees with the VAT the merchant said', async () => {
    const { storeId } = await setup();
    const connection = await prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    const parcel = (id: string, data: object = {}) => prisma.courierShipment.create({ data: { storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: id, kind: 'FORWARD', rawType: 'SEND', status: 'DELIVERED', rawState: '45', statusOccurredAt: new Date('2026-03-05T10:00:00Z'), lastSeenAt: now, currencyCode: 'EGP', shippingFeeAmount: 50, codFeeAmount: 0, ...data } });
    await parcel('a');
    await parcel('b', { status: 'RETURNED', codFeeAmount: null });
    await parcel('moving', { status: 'IN_TRANSIT' });
    await parcel('february', { statusOccurredAt: new Date('2026-02-05T10:00:00Z') });
    const row = async () => (await vat.read(storeId, {})).paid.fees.items[0];
    expect(await row()).toMatchObject({ source: 'COURIER', name: 'Bosta', bills: 2, unknownBills: 2, amount: 100, vat: null, missing: 'NOT_SAID', canSay: true });
    await prisma.courierConnection.update({ where: { id: connection.id }, data: { feeVat: 'ON_TOP', feeVatPercent: 14 } });
    expect(await row()).toMatchObject({ amount: 100, vat: 14, vatOnTop: true, vatPercent: 14, unknownBills: 0, missing: null });
    // Cash was collected and the fee for that is not known.
    await parcel('cod', { codAmount: 500, codFeeAmount: null });
    expect(await row()).toMatchObject({ bills: 3, unknownBills: 1, missing: 'NOT_SAID' });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
    });
  });
});
