import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { CostService } from '../../../src/modules/costs/cost.service.js';
import { ReturnsService } from '../../../src/modules/costs/returns.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const d = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const NOW = d('2026-03-10');

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Returns', myshopifyDomain: `ret-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  const product = await prisma.product.create({ data: { storeId: store.id, shopifyProductId: `p-${unique}`, title: 'Tee', status: 'ACTIVE' } });
  const variant = await prisma.productVariant.create({ data: { storeId: store.id, productId: product.id, shopifyVariantId: `v-${unique}`, title: 'M' } });
  await prisma.variantCost.create({ data: { variantId: variant.id, amount: 50, currency: 'EGP', source: 'SHOPIFY', effectiveFrom: d('2026-01-01') } });
  const order = await prisma.order.create({
    data: {
      storeId: store.id,
      shopifyOrderId: `gid://shopify/Order/${randomUUID()}`,
      name: '#1001',
      shopifyCreatedAt: d('2026-03-05'),
      currencyCode: 'EGP',
      displayFulfillmentStatus: 'FULFILLED',
      lineItems: {
        create: { shopifyLineItemId: randomUUID(), productId: product.id, variantId: variant.id, title: 'Tee', quantity: 3, currentQuantity: 2, originalTotal: 600, discountedTotal: 600 },
      },
    },
    include: { lineItems: true },
  });
  const line = order.lineItems[0]!;
  const refund = await prisma.refund.create({ data: { orderId: order.id, shopifyRefundId: `r-${unique}`, shopifyCreatedAt: d('2026-03-07'), totalRefunded: 200 } });
  await prisma.refundLineItem.create({ data: { refundId: refund.id, orderLineItemId: line.id, quantity: 1, subtotal: 200, restocked: true, restockType: 'RETURN' } });
  return { storeId: store.id, order, line };
}

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.returnLossCost.deleteMany({ where: { storeId } });
    await prisma.courierShipment.deleteMany({ where: { storeId } });
    await prisma.courierConnection.deleteMany({ where: { storeId } });
    await prisma.returnInspection.deleteMany({ where: { storeId } });
    await prisma.refundLineItem.deleteMany({ where: { orderLineItem: { order: { storeId } } } });
    await prisma.refund.deleteMany({ where: { order: { storeId } } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId } } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.variantCost.deleteMany({ where: { variant: { storeId } } });
    await prisma.productVariant.deleteMany({ where: { storeId } });
    await prisma.product.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('returns and net revenue with a real database (AHM-183)', () => {
  const service = () => new ReturnsService(undefined, new CostService(undefined, () => NOW), () => NOW);

  it('reverses COGS for the restocked unit and keeps one product cost per sold unit', async () => {
    const s = await setup();
    const result = await service().orderReturn(s.storeId, s.order.id);
    const line = result.economics.lines[0]!;
    expect(line.units).toMatchObject({ sold: 3, refunded: 1, restocked: 1, net: 2 });
    expect(line.revenue).toMatchObject({ status: 'KNOWN', net: 400, refunded: 200 });
    expect(line.cogs).toMatchObject({ status: 'KNOWN', sold: 150, reversed: 50, net: 100 });
    expect(result.economics.flags).toEqual([]);
    expect(result.returnLoss?.returnLoss.status).toBe('UNKNOWN'); // not inspected
  });

  it('stores an inspection and merchant costs, idempotent by event id, append-only with reversals', async () => {
    const s = await setup();
    const svc = service();
    await svc.setInspection(s.storeId, null, s.order.id, { condition: 'RECOVERABLE', note: 'fine' });
    const first = await svc.addCost(s.storeId, null, s.order.id, { component: 'RETURN_SHIPPING', amount: 40, reference: 'INV-1', eventId: 'e-1', confirmed: true });
    expect(first.created).toBe(true);
    expect(first.returnLoss?.returnLoss).toMatchObject({ status: 'KNOWN', total: 40, components: { RETURN_SHIPPING: 40 } });
    expect(first.returnLoss?.productCostTreatment).toBe('NOT_A_LOSS');

    const replay = await svc.addCost(s.storeId, null, s.order.id, { component: 'RETURN_SHIPPING', amount: 40, reference: 'INV-1', eventId: 'e-1', confirmed: true });
    expect(replay.created).toBe(false);
    expect(await prisma.returnLossCost.count({ where: { storeId: s.storeId } })).toBe(1);

    const reversed = await svc.addCost(s.storeId, null, s.order.id, { component: 'RETURN_SHIPPING', amount: -15, reference: 'credit', reverses: 'e-1', confirmed: true });
    expect(reversed.returnLoss?.returnLoss.total).toBe(25);
    expect(await prisma.returnLossCost.count({ where: { storeId: s.storeId } })).toBe(2);

    await expect(svc.addCost(s.storeId, null, s.order.id, { component: 'HANDLING', amount: -1, reference: 'x', reverses: 'missing', confirmed: true })).rejects.toMatchObject({ code: 'RETURN_COST_EVENT_NOT_FOUND' });
  });

  it('keeps an unconfirmed cost pending and a lost product in COGS exactly once', async () => {
    const s = await setup();
    const svc = service();
    await svc.setInspection(s.storeId, null, s.order.id, { condition: 'LOST' });
    const result = await svc.addCost(s.storeId, null, s.order.id, { component: 'HANDLING', amount: 12, reference: 'note', confirmed: false });
    expect(result.returnLoss?.returnLoss).toMatchObject({ status: 'PENDING_CONFIRMATION', pendingTotal: 12, recognisedTotal: 0 });
    expect(result.returnLoss?.productCostTreatment).toBe('CANONICAL_COGS');
    expect(result.returnLoss?.productCostInReturnLoss).toBe(0);
  });

  it('records a courier charge from the sync once per event and never lets one store touch another', async () => {
    const s = await setup();
    const other = await setup();
    const svc = service();
    const charge = { orderId: s.order.id, eventId: 'bosta:1', component: 'RETURN_SHIPPING' as const, amount: 30, currencyCode: 'EGP', reference: 'BOSTA-77', confirmedAt: NOW };
    expect((await svc.recordCourierCharge(s.storeId, charge)).created).toBe(true);
    expect((await svc.recordCourierCharge(s.storeId, charge)).created).toBe(false);
    await expect(svc.recordCourierCharge(other.storeId, charge)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
    await expect(svc.orderReturn(other.storeId, s.order.id)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
    await expect(svc.setInspection(other.storeId, null, s.order.id, { condition: 'LOST' })).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
  });

  it('summarises per product over a range, with unknown never zero', async () => {
    const s = await setup();
    const svc = service();
    const summary = await svc.productSummary(s.storeId, { from: '2026-03-01', to: '2026-03-10', days: 10 });
    expect(summary.orders).toBe(1);
    expect(summary.products).toHaveLength(1);
    expect(summary.products[0]).toMatchObject({ unitsSold: 3, unitsRefunded: 1, unitsRestocked: 1, netRevenue: 400, netCogs: 100, revenueStatus: 'KNOWN', cogsStatus: 'KNOWN', mixedCurrencies: false });
    // The order currency is stated, so a screen never has to assume the store currency.
    expect(summary.products[0]!.currency).toEqual(expect.any(String));
    expect(summary.returnLoss).toHaveProperty('currency');
    await prisma.variantCost.deleteMany({ where: { variant: { storeId: s.storeId } } });
    const unknown = await svc.productSummary(s.storeId, { from: '2026-03-01', to: '2026-03-10', days: 10 });
    expect(unknown.products[0]).toMatchObject({ netCogs: null, cogsStatus: 'INCOMPLETE', netRevenue: 400 });
  });

  it('lists the returned orders nobody checked, and only those, until an inspection or a cost closes them', async () => {
    const s = await setup();
    const other = await setup();
    const svc = service();
    const page = { page: 1, limit: 50 };
    const list = await svc.openReturns(s.storeId, page);
    expect(list).toMatchObject({ range: null, total: 1, hasMore: false });
    expect(list.orders).toEqual([
      {
        orderId: s.order.id,
        state: 'NOT_CHECKED',
        name: '#1001',
        orderDate: '2026-03-05',
        lastRefundDate: '2026-03-07',
        currency: 'EGP',
        refundedAmount: 200,
        returnedUnits: 1,
        restockedUnits: 1,
        items: [{ title: 'Tee', sku: null, returnedUnits: 1, restockedUnits: 1 }],
      },
    ]);
    // The same orders the per-product report counts as not inspected.
    expect((await svc.productSummary(s.storeId, { from: '2026-03-01', to: '2026-03-10', days: 10 })).returnLoss.ordersNotInspected).toBe(list.total);
    expect((await svc.openReturns(s.storeId, { ...page, from: '2026-03-06', to: '2026-03-10' })).total).toBe(0);
    // Money leaves a cancelled order out, so the list does too.
    await prisma.order.update({ where: { id: s.order.id }, data: { cancelledAt: d('2026-03-08') } });
    expect((await svc.openReturns(s.storeId, page)).total).toBe(0);
    await prisma.order.update({ where: { id: s.order.id }, data: { cancelledAt: null } });
    await svc.setInspection(s.storeId, null, s.order.id, { condition: 'RECOVERABLE' });
    expect((await svc.openReturns(s.storeId, page)).orders).toEqual([]);
    // On the list exactly while Money cannot state the return loss.
    expect((await svc.orderReturn(s.storeId, s.order.id)).returnLoss?.returnLoss.status).toBe('NONE_RECORDED');
    expect((await svc.orderReturn(other.storeId, other.order.id)).returnLoss?.returnLoss.status).toBe('UNKNOWN');
    // The other store's return is untouched, and a recorded cost closes it as well.
    expect((await svc.openReturns(other.storeId, page)).total).toBe(1);
    await svc.addCost(other.storeId, null, other.order.id, { component: 'RETURN_SHIPPING', amount: 40, reference: 'INV-1', confirmed: true });
    expect((await svc.openReturns(other.storeId, page)).total).toBe(0);
    expect((await svc.orderReturn(other.storeId, other.order.id)).returnLoss?.returnLoss.status).toBe('KNOWN');
  });

  it('lists a return under the month its parcel was delivered in, not the one the order was placed in', async () => {
    const s = await setup();
    const svc = service();
    const total = async (from: string, to: string) => (await svc.openReturns(s.storeId, { page: 1, limit: 50, from, to })).total;
    expect([await total('2026-03-01', '2026-03-31'), await total('2026-04-01', '2026-04-30')]).toEqual([1, 0]);
    const connection = await prisma.courierConnection.create({ data: { storeId: s.storeId, provider: 'BOSTA', credentialCiphertext: 'test-ciphertext', status: 'ACTIVE' } });
    await prisma.courierShipment.create({ data: { storeId: s.storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'FORWARD', status: 'DELIVERED', statusOccurredAt: d('2026-04-02'), linkedOrderId: s.order.id } });
    expect([await total('2026-03-01', '2026-03-31'), await total('2026-04-01', '2026-04-30')]).toEqual([0, 1]);
    expect((await svc.oldestOpenReturns(s.storeId, { from: '2026-04-01', to: '2026-04-30' }, 5)).openTotal).toBe(1);
  });

  it('with the store default on, unchecked returns count as known; an open courier fee does not, and off brings Unknown back', async () => {
    const s = await setup();
    const svc = service();
    const page = { page: 1, limit: 50 };
    const status = async () => (await svc.orderReturn(s.storeId, s.order.id)).returnLoss?.returnLoss.status;
    expect(await svc.returnSetting(s.storeId)).toEqual({ backInStockUnlessLost: false, updatedAt: null });
    expect(await svc.openReturns(s.storeId, page)).toMatchObject({ total: 1, counts: { unknown: 1, bySetting: 0 }, orders: [{ state: 'NOT_CHECKED' }] });

    expect(await svc.setReturnSetting(s.storeId, null, true)).toMatchObject({ backInStockUnlessLost: true });
    expect(await status()).toBe('NONE_RECORDED');
    expect(await svc.openReturns(s.storeId, page)).toMatchObject({ total: 1, counts: { unknown: 0, bySetting: 1 }, orders: [{ state: 'BY_SETTING' }] });
    // Nothing was written on the order.
    expect(await prisma.returnInspection.count({ where: { storeId: s.storeId } })).toBe(0);

    // A parcel on its way back with no fee yet: the setting does not stand in for it.
    const connection = await prisma.courierConnection.create({ data: { storeId: s.storeId, provider: 'BOSTA', credentialCiphertext: 'test-ciphertext', status: 'ACTIVE' } });
    const leg = await prisma.courierShipment.create({ data: { storeId: s.storeId, courierConnectionId: connection.id, provider: 'BOSTA', providerShipmentId: randomUUID(), kind: 'RETURN_TO_SENDER', status: 'RETURNED', linkedOrderId: s.order.id } });
    expect(await status()).toBe('UNKNOWN');
    expect(await svc.openReturns(s.storeId, page)).toMatchObject({ counts: { unknown: 1, bySetting: 0 }, orders: [{ state: 'COURIER_FEE_NOT_KNOWN' }] });
    // A fee of exactly 0 is known.
    await prisma.courierShipment.update({ where: { id: leg.id }, data: { shippingFeeAmount: 0, currencyCode: 'EGP' } });
    expect(await status()).toBe('NONE_RECORDED');

    await svc.setReturnSetting(s.storeId, null, false);
    expect(await status()).toBe('UNKNOWN');
  });
});
