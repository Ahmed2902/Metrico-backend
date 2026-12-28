import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Prisma } from '../../../../src/generated/prisma/client.js';
import { prisma } from '../../../../src/lib/prisma.js';
import { readOrderSalesOfDays, sumOrderSales } from '../../../../src/modules/analytics-core/index.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const stores: string[] = [];
afterEach(async () => {
  for (const id of stores.splice(0)) {
    await prisma.refundLineItem.deleteMany({ where: { refund: { order: { storeId: id } } } });
    await prisma.refund.deleteMany({ where: { order: { storeId: id } } });
    await prisma.orderLineItem.deleteMany({ where: { order: { storeId: id } } });
    await prisma.order.deleteMany({ where: { storeId: id } });
    await prisma.storeFeatureFlag.deleteMany({ where: { storeId: id } });
    await prisma.store.delete({ where: { id } });
  }
});

const STORE = { currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' };

async function store() {
  const unique = randomUUID();
  const { id } = await prisma.store.create({ data: { shopifyShopId: unique, name: 'Order sales', myshopifyDomain: `${unique}.myshopify.com`, ...STORE } });
  stores.push(id);
  await prisma.storeFeatureFlag.createMany({ data: ['order-discount-net', 'sales-without-tax'].map((key) => ({ storeId: id, key, enabled: true })) });
  return id;
}

/** 228 with 14% VAT inside: 200 without it. */
async function order(storeId: string, at: string, patch: Partial<Prisma.OrderUncheckedCreateInput> = {}, lines = 1) {
  const key = randomUUID();
  return prisma.order.create({
    data: {
      storeId, shopifyOrderId: key, name: key.slice(0, 8), shopifyCreatedAt: new Date(at), processedAt: new Date(at), currencyCode: 'EGP', taxesIncluded: true, currentTotalTaxAmount: 28 * lines,
      // What the customer paid holds the VAT and 50 of shipping.
      currentTotalAmount: 228 * lines + 50, currentShippingAmount: 50, customerJourneyReady: true, customerOrderIndex: 1,
      ...patch,
      lineItems: { create: Array.from({ length: lines }, (_, i) => ({ shopifyLineItemId: `${key}-${i}`, title: 'Shirt', quantity: 2, currentQuantity: 2, originalTotal: 228, discountedTotal: 228, totalDiscount: 0, discountAllocations: [],
        taxLines: [{ priceSet: { shopMoney: { amount: '28', currencyCode: 'EGP' } } }] })) },
    },
    include: { lineItems: true },
  });
}

const DAY = { from: '2026-03-05', to: '2026-03-05' };
const read = async (storeId: string) => sumOrderSales(await readOrderSalesOfDays(storeId, STORE, DAY));

describeDatabase('what the placed orders sold, from the database', () => {
  it('leaves out VAT, shipping, tests, cancelled orders and other currencies, and files an order under the store day', async () => {
    const id = await store();
    await order(id, '2026-03-05T12:00:00Z', {}, 2);
    // 22:30 UTC on the 4th is 00:30 on the 5th in Cairo.
    await order(id, '2026-03-04T22:30:00Z', { customerOrderIndex: 3 });
    await order(id, '2026-03-05T12:00:00Z', { isTest: true });
    await order(id, '2026-03-05T12:00:00Z', { cancelledAt: new Date('2026-03-06T00:00:00Z') });
    await order(id, '2026-03-05T12:00:00Z', { currencyCode: 'USD' });
    const rows = await readOrderSalesOfDays(id, STORE, DAY);
    expect(sumOrderSales(rows)).toEqual({ sales: 600, netSales: 600, knownNetSales: 600, aov: 300 });
    expect(rows.map((r) => [r.period, r.segment, r.day, r.orders, r.sales]).sort()).toEqual([['CURRENT', 'NEW', '2026-03-05', 1, 400], ['CURRENT', 'RETURNING', '2026-03-05', 1, 200]]);
  });

  it('a returned item lowers net sales, not the average order value', async () => {
    const id = await store();
    const sold = await order(id, '2026-03-05T12:00:00Z', { currentTotalTaxAmount: 14 });
    await prisma.orderLineItem.update({ where: { id: sold.lineItems[0]!.id }, data: { currentQuantity: 1 } });
    await prisma.refund.create({ data: { orderId: sold.id, shopifyRefundId: randomUUID(), totalRefunded: 114, currencyCode: 'EGP', lineItems: { create: { orderLineItemId: sold.lineItems[0]!.id, quantity: 1, subtotal: 114, tax: 14 } } } });
    expect(await read(id)).toEqual({ sales: 200, netSales: 100, knownNetSales: 100, aov: 200 });
  });

  it('money given back without an item lowers net sales, and one whose shipping was not read leaves them Unknown', async () => {
    const id = await store();
    const sold = await order(id, '2026-03-05T12:00:00Z');
    const back = await prisma.refund.create({ data: { orderId: sold.id, shopifyRefundId: randomUUID(), totalRefunded: 30, shippingSubtotal: 0, shippingTax: 0, currencyCode: 'EGP' } });
    expect(await read(id)).toEqual({ sales: 200, netSales: 170, knownNetSales: 170, aov: 200 });
    await prisma.refund.update({ where: { id: back.id }, data: { shippingSubtotal: null } });
    expect(await read(id)).toEqual({ sales: 200, netSales: null, knownNetSales: 0, aov: 200 });
  });

  it('a line whose VAT was not read makes the total Unknown, and says how many orders', async () => {
    const id = await store();
    await order(id, '2026-03-05T12:00:00Z');
    const unread = await order(id, '2026-03-05T12:00:00Z');
    await prisma.orderLineItem.updateMany({ where: { orderId: unread.id }, data: { taxLines: { not: 'an array' } } });
    expect(await read(id)).toEqual({ sales: null, netSales: null, knownNetSales: 200, aov: null });
  });

  it('an order without any line sold nothing', async () => {
    const id = await store();
    await order(id, '2026-03-05T12:00:00Z', {}, 0);
    expect(await read(id)).toEqual({ sales: 0, netSales: 0, knownNetSales: 0, aov: 0 });
  });
});
