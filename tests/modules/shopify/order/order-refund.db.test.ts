import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Prisma } from '../../../../src/generated/prisma/client.js';
import { prisma } from '../../../../src/lib/prisma.js';
import { orderRefundSql } from '../../../../src/modules/shopify/index.js';
import { ShopifyOrderRepository } from '../../../../src/modules/shopify/order/shopify-order.repository.js';
import { ORDER_REFUND_CASES, refundRow } from './order-refund.cases.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;

describeDatabase('money given back on an order, in SQL', () => {
  it('gives the shared cases the same answer, and finds the refunds whose shipping is still to be read', async () => {
    const answers: Array<[string, number | null]> = [];
    const unique = randomUUID();
    const store = await prisma.store.create({ data: { shopifyShopId: unique, name: 'Refunds', myshopifyDomain: `${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'UTC' } });
    try {
      for (const [i, c] of ORDER_REFUND_CASES.entries()) {
        const order = await prisma.order.create({ data: { storeId: store.id, shopifyOrderId: `refund-${i}`, name: `#${i}`, shopifyCreatedAt: new Date('2026-03-05T12:00:00Z'), currencyCode: 'EGP', taxesIncluded: c.taxesIncluded,
          lineItems: { create: { shopifyLineItemId: `refund-${i}`, title: 'Shirt', quantity: 5, currentQuantity: 5 } } }, include: { lineItems: true } });
        for (const [n, r] of c.refunds.map(refundRow).entries())
          await prisma.refund.create({ data: { ...r, orderId: order.id, shopifyRefundId: `refund-${i}-${n}`, lineItems: { create: r.lineItems.map((line) => ({ ...line, orderLineItemId: order.lineItems[0]!.id, quantity: 1 })) } } });
        const [row] = await prisma.$queryRaw<Array<{ back: Prisma.Decimal | null }>>(Prisma.sql`SELECT ${orderRefundSql(Prisma.sql`o`)} AS back FROM "Order" o WHERE o."id" = ${order.id}::uuid`);
        answers.push([c.name, row!.back === null ? null : Number(row!.back)]);
      }
      expect(answers).toEqual(ORDER_REFUND_CASES.map((c) => [c.name, c.expected]));

      const repository = new ShopifyOrderRepository();
      const [waiting, ...none] = await repository.findRefundsWithoutShippingRead(store.id);
      expect(none).toEqual([]);
      await repository.saveRefundedShipping(store.id, waiting!.shopifyRefundId, { subtotal: '10', tax: '0' });
      expect(await repository.findRefundsWithoutShippingRead(store.id)).toEqual([]);
      const saved = await prisma.refund.findFirstOrThrow({ where: { shopifyRefundId: waiting!.shopifyRefundId, order: { storeId: store.id } } });
      await repository.saveRefundedShipping(store.id, waiting!.shopifyRefundId, { subtotal: '10.00', tax: '0.00' });
      // Unchanged: the row keeps its age, so no stored profit is worked out again for nothing.
      expect((await prisma.refund.findUniqueOrThrow({ where: { id: saved.id } })).updatedAt).toEqual(saved.updatedAt);
    } finally {
      await prisma.refundLineItem.deleteMany({ where: { refund: { order: { storeId: store.id } } } });
      await prisma.refund.deleteMany({ where: { order: { storeId: store.id } } });
      await prisma.orderLineItem.deleteMany({ where: { order: { storeId: store.id } } });
      await prisma.order.deleteMany({ where: { storeId: store.id } });
      await prisma.store.delete({ where: { id: store.id } });
    }
  }, 30_000);
});
