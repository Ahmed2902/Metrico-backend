import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '../../../../src/lib/prisma.js';
import { refundTaxCheck } from '../../../../src/modules/shopify/order/refund-tax-check.repository.js';
import { allocation } from './line-value.cases.js';
import { taxLine } from './line-tax.cases.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;

const STORES = { agreeing: '00000000-0000-4000-8000-0000000c4ec1', contradicting: '00000000-0000-4000-8000-0000000c4ec2', none: '00000000-0000-4000-8000-0000000c4ec3', big: '00000000-0000-4000-8000-0000000c4ec4' };
const SINCE = new Date('2026-01-01T00:00:00Z');

interface Seed { at?: string; currency?: string; taxesIncluded?: boolean; isTest?: boolean; cancelled?: boolean; price?: string; tax?: string; subtotal: string | null; refundTax: string | null }

/** One order of 3 units (342.00 with 42.00 of tax inside, unless said otherwise) with one unit refunded. */
async function seed(storeId: string, key: string, c: Seed) {
  const currency = c.currency ?? 'EGP';
  const order = await prisma.order.create({
    data: {
      storeId, shopifyOrderId: key, name: key, shopifyCreatedAt: new Date(c.at ?? '2026-03-05T12:00:00Z'), currencyCode: currency, taxesIncluded: c.taxesIncluded ?? true, isTest: c.isTest ?? false,
      cancelledAt: c.cancelled ? new Date('2026-03-06T00:00:00Z') : null,
      lineItems: { create: { shopifyLineItemId: key, title: key, quantity: 3, currentQuantity: 2, originalTotal: c.price ?? '342.00', discountedTotal: c.price ?? '342.00', totalDiscount: 0, discountAllocations: [allocation('0', currency)], taxLines: [taxLine(c.tax ?? '42.00', currency)] } },
    },
    include: { lineItems: true },
  });
  await prisma.refund.create({ data: { orderId: order.id, shopifyRefundId: key, lineItems: { create: { orderLineItemId: order.lineItems[0]!.id, quantity: 1, subtotal: c.subtotal, tax: c.refundTax } } } });
}

/** With its tax a unit is 114.00, without it 100.00. */
const holds = { subtotal: '114.00', refundTax: '14.00' };
const doesNot = { subtotal: '100.00', refundTax: '14.00' };

const remove = async () => {
  const where = { storeId: { in: Object.values(STORES) } };
  await prisma.refundLineItem.deleteMany({ where: { refund: { order: where } } });
  await prisma.refund.deleteMany({ where: { order: where } });
  await prisma.orderLineItem.deleteMany({ where: { order: where } });
  await prisma.order.deleteMany({ where });
  await prisma.store.deleteMany({ where: { id: { in: Object.values(STORES) } } });
};

describeDatabase('the check of a store’s refunds before sales are counted without tax', () => {
  beforeAll(async () => {
    await remove();
    for (const [name, id] of Object.entries(STORES))
      await prisma.store.create({ data: { id, shopifyShopId: `refund-check-${name}`, name, myshopifyDomain: `refund-check-${name}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });

    await seed(STORES.agreeing, 'a1', holds);
    await seed(STORES.agreeing, 'a2', { currency: 'JPY', price: '1101', tax: '100', subtotal: '367', refundTax: '33' });
    // None of these can be tested or counts: tax too small, unread, on top, older than the window, a test order, a cancelled one.
    await seed(STORES.agreeing, 'x1', { price: '0.42', tax: '0.06', subtotal: '0.12', refundTax: '0.02' });
    await seed(STORES.agreeing, 'x2', { ...doesNot, refundTax: null });
    await seed(STORES.agreeing, 'x3', { ...doesNot, taxesIncluded: false });
    await seed(STORES.agreeing, 'x4', { ...doesNot, at: '2025-12-31T23:59:59Z' });
    await seed(STORES.agreeing, 'x5', { ...doesNot, isTest: true });
    await seed(STORES.agreeing, 'x6', { ...doesNot, cancelled: true });

    await seed(STORES.contradicting, 'c1', holds);
    await seed(STORES.contradicting, 'c2', doesNot);
    await seed(STORES.contradicting, 'c3', { currency: 'JPY', price: '1101', tax: '100', subtotal: '334', refundTax: '33' });

    // 5,000 orders with a line each, one in ten refunded.
    await prisma.$executeRaw`
      INSERT INTO "Order" ("id", "storeId", "shopifyOrderId", "name", "shopifyCreatedAt", "currencyCode", "taxesIncluded", "createdAt", "updatedAt")
      SELECT gen_random_uuid(), ${STORES.big}::uuid, 'big-' || n, '#' || n, TIMESTAMP '2026-03-05', 'EGP', TRUE, NOW(), NOW() FROM generate_series(1, 5000) n`;
    await prisma.$executeRaw`
      INSERT INTO "OrderLineItem" ("id", "orderId", "shopifyLineItemId", "title", "quantity", "currentQuantity", "originalTotal", "discountedTotal", "totalDiscount", "discountAllocations", "taxLines", "createdAt", "updatedAt")
      SELECT gen_random_uuid(), o."id", o."shopifyOrderId", 'x', 3, 2, 342, 342, 0, '[]'::jsonb, ${JSON.stringify([taxLine('42.00')])}::jsonb, NOW(), NOW() FROM "Order" o WHERE o."storeId" = ${STORES.big}::uuid`;
    await prisma.$executeRaw`
      INSERT INTO "Refund" ("id", "orderId", "shopifyRefundId", "createdAt", "updatedAt")
      SELECT gen_random_uuid(), o."id", o."shopifyOrderId", NOW(), NOW() FROM "Order" o WHERE o."storeId" = ${STORES.big}::uuid AND o."name" LIKE '%0'`;
    await prisma.$executeRaw`
      INSERT INTO "RefundLineItem" ("id", "refundId", "orderLineItemId", "quantity", "subtotal", "tax")
      SELECT gen_random_uuid(), r."id", li."id", 1, 114, 14 FROM "Refund" r
      INNER JOIN "Order" o ON o."id" = r."orderId" INNER JOIN "OrderLineItem" li ON li."orderId" = o."id" WHERE o."storeId" = ${STORES.big}::uuid`;
  }, 60_000);

  afterAll(remove, 60_000);

  it('counts the refunds that can show it, and none disagrees', async () => {
    expect(await refundTaxCheck(STORES.agreeing, SINCE)).toEqual({ checked: 2, contradicting: 0 });
  });

  it('counts the ones that do not hold their tax, in cents and in whole yen', async () => {
    expect(await refundTaxCheck(STORES.contradicting, SINCE)).toEqual({ checked: 3, contradicting: 2 });
  });

  it('says nothing was checked on a store without refunds, whatever other stores have', async () => {
    expect(await refundTaxCheck(STORES.none, SINCE)).toEqual({ checked: 0, contradicting: 0 });
  });

  it('stays fast on a big store', async () => {
    const started = Date.now();
    expect(await refundTaxCheck(STORES.big, SINCE)).toEqual({ checked: 500, contradicting: 0 });
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
