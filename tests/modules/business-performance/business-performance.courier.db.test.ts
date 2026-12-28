import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { BusinessPerformanceService } from '../../../src/modules/business-performance/business-performance.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];

async function setup(connectedAt: Date) {
  const unique = randomUUID();
  const s = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Courier revenue', myshopifyDomain: `rev-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(s.id);
  const connection = await prisma.courierConnection.create({ data: { storeId: s.id, provider: 'BOSTA', credentialCiphertext: 'x', createdAt: connectedAt } });
  return { storeId: s.id, connectionId: connection.id };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.courierShipmentOrderLink.deleteMany({ where: { storeId } });
      await tx.courierShipment.updateMany({ where: { storeId }, data: { linkedOrderId: null } });
      await tx.courierShipmentEvent.deleteMany({ where: { storeId } });
      await tx.courierShipment.deleteMany({ where: { storeId } });
      await tx.courierConnection.deleteMany({ where: { storeId } });
      await tx.orderPaymentGateway.deleteMany({ where: { order: { storeId } } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
    });
  }
});

describeDatabase('cash of refused parcels', () => {
  it('counts one trip back once, with the cash of its first parcel, and leaves out what was collected', async () => {
    const s = await setup(new Date('2026-12-01T00:00:00Z'));
    const mk = (gateway: string) => prisma.order.create({
      data: { storeId: s.storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: gateway, shopifyCreatedAt: new Date('2026-12-02T10:00:00Z'), currencyCode: 'EGP', currentTotalAmount: '1000', displayFinancialStatus: gateway === 'paymob' ? 'PAID' : 'PENDING', paymentGateways: { create: { storeId: s.storeId, gatewayKey: gateway, gatewayName: gateway } } },
    });
    const at = new Date('2026-12-05T10:00:00Z');
    const ship = (linkedOrderId: string | null, kind: string, status: string, codAmount: number | null) => prisma.courierShipment.create({
      data: { storeId: s.storeId, courierConnectionId: s.connectionId, provider: 'BOSTA', providerShipmentId: randomUUID(), kind, status, statusOccurredAt: at, codAmount, currencyCode: codAmount === null ? null : 'EGP', linkedOrderId } as never,
    });
    const cod = 'cash_on_delivery_cod';
    await ship((await mk(cod)).id, 'FORWARD', 'RETURNED', 100);
    // The way back is a parcel of its own, once with the first one still "failed" and once with both closed.
    const two = await mk(cod);
    await ship(two.id, 'FORWARD', 'DELIVERY_FAILED', 200);
    await ship(two.id, 'RETURN_TO_SENDER', 'RETURNED', 0);
    const both = await mk(cod);
    await ship(both.id, 'FORWARD', 'RETURNED', 300);
    await ship(both.id, 'RETURN_TO_SENDER', 'RETURNED', null);
    await ship((await mk('paymob')).id, 'FORWARD', 'RETURNED', null);
    await ship((await mk(cod)).id, 'FORWARD', 'RETURNED', null);
    // Delivered and sent back by the customer: the cash was collected.
    const sentBack = await mk(cod);
    await ship(sentBack.id, 'FORWARD', 'DELIVERED', 5000);
    await ship(sentBack.id, 'CUSTOMER_RETURN', 'RETURNED', null);
    const reversed = await ship((await mk(cod)).id, 'FORWARD', 'RETURNED', 7000);
    await prisma.courierShipmentEvent.create({ data: { storeId: s.storeId, shipmentId: reversed.id, occurredAt: at, status: 'DELIVERED', source: 'WEBHOOK', rawType: 'SEND', rawState: '45' } });

    const repository = new BusinessPerformanceRepository();
    const window = [new Date('2026-12-05T00:00:00Z'), new Date('2026-12-06T00:00:00Z')] as const;
    const amounts = (await repository.courierNotCollected(s.storeId, ...window)).map((r) => r.codAmount).sort((a, b) => (a ?? -1) - (b ?? -1));
    expect(amounts).toEqual([null, 0, 100, 200, 300]);
    const cash = await repository.courierCash(s.storeId, ...window);
    expect(cash.filter((r) => r.status === 'DELIVERED').map((r) => r.codAmount)).toEqual([5000]);
  });

  it('adds up the VAT inside prices, and nothing of orders whose tax is on top', async () => {
    const s = await setup(new Date('2026-12-01T00:00:00Z'));
    const mk = (taxesIncluded: boolean | null, tax: number) => prisma.order.create({
      data: { storeId: s.storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name: '#', shopifyCreatedAt: new Date('2026-12-02T10:00:00Z'), currencyCode: 'EGP', currentTotalAmount: '1140', taxesIncluded, currentTotalTaxAmount: tax },
    });
    const ids = (await Promise.all([mk(true, 140), mk(true, 14.35), mk(true, 0), mk(false, 99), mk(null, 77)])).map((o) => o.id);
    const repository = new BusinessPerformanceRepository();
    expect(await repository.vatInPrices(s.storeId, ids)).toEqual({ orders: 2, amount: 154.35, unread: 1 });
    expect(await repository.vatInPrices(randomUUID(), ids)).toEqual({ orders: 0, amount: 0, unread: 0 });
  });
});

describeDatabase('courier-confirmed revenue with a real database (AHM-210)', () => {
  const service = () => new BusinessPerformanceService(new BusinessPerformanceRepository(), () => new Date('2026-12-10T10:00:00Z'));
  const range = { from: '2026-12-01', to: '2026-12-10', days: 10 };

  it('confirms a delivered order, reverses a returned one once, and leaves an earlier order Assumed', async () => {
    const s = await setup(new Date('2026-12-03T00:00:00Z'));
    const mk = (name: string, created: string, extra: Record<string, unknown> = {}) =>
      prisma.order.create({
        data: { storeId: s.storeId, shopifyOrderId: `gid://shopify/Order/${randomUUID()}`, name, shopifyCreatedAt: new Date(created), currencyCode: 'EGP', currentTotalAmount: '1000', displayFinancialStatus: 'PAID', ...extra },
      });
    const [early, doneOrder, returnedOrder] = [
      await mk('#1', '2026-12-02T10:00:00Z'),
      await mk('#2', '2026-12-04T10:00:00Z'),
      await mk('#3', '2026-12-04T11:00:00Z', { displayFinancialStatus: 'REFUNDED' }),
    ];
    const ship = (orderId: string, status: 'DELIVERED' | 'RETURNED', at: string) =>
      prisma.courierShipment.create({
        data: {
          storeId: s.storeId, courierConnectionId: s.connectionId, provider: 'BOSTA', providerShipmentId: randomUUID(),
          kind: 'FORWARD', status, statusOccurredAt: new Date(at), linkedOrderId: orderId,
        },
      });
    await ship(doneOrder.id, 'DELIVERED', '2026-12-06T09:00:00Z');
    const back = await ship(returnedOrder.id, 'RETURNED', '2026-12-09T09:00:00Z');
    await prisma.courierShipmentEvent.create({
      data: { storeId: s.storeId, shipmentId: back.id, occurredAt: new Date('2026-12-05T09:00:00Z'), status: 'DELIVERED', source: 'WEBHOOK', rawType: 'SEND', rawState: '45' },
    });

    const out = await service().read(s.storeId, range);
    expect(early.id).toBeTruthy();
    expect(out.revenue.byState.ASSUMED).toMatchObject({ orders: 1, amount: 1000 });
    expect(out.revenue.byState.DELIVERED).toMatchObject({ orders: 1, amount: 1000 });
    expect(out.revenue.byState.EXCLUDED).toMatchObject({ orders: 1, amount: 1000 });
    expect(out.courier).toMatchObject({ mode: 'bosta', switchDate: '2026-12-03', confirmedDelivered: 1, reversed: 1, assumedBeforeConnection: 1 });
    expect(out.reconciliation).toMatchObject({ courierReversedAmount: 1000, alsoRefundedInShopify: 1 });
    const byDate = Object.fromEntries(out.series.event.map((b) => [b.date, b]));
    expect(byDate['2026-12-06']?.byState.DELIVERED?.amount).toBe(1000);
    expect(byDate['2026-12-09']?.byState.EXCLUDED?.amount).toBe(1000);
    // The returned order keeps its original recognition on the delivery date from the courier's history.
    expect(byDate['2026-12-05']?.byState.DELIVERED?.amount).toBe(1000);
  });
});
