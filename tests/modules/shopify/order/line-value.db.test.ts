import { describe, expect, it } from 'vitest';

import { Prisma } from '../../../../src/generated/prisma/client.js';
import { prisma } from '../../../../src/lib/prisma.js';
import { lineSales } from '../../../../src/modules/shopify/order/line-value.js';
import { lineNetTotalSql, lineRefundSql, lineValueSql, refundReadabilitySql } from '../../../../src/modules/shopify/order/line-value.sql.js';
import { LINE_TAX_CASES, taxRow } from './line-tax.cases.js';
import { LINE_CASES } from './line-value.cases.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;

/** The shared cases through the SQL fragments. A wrong value or a failed query here means the two implementations differ. */
describeDatabase('line value in SQL equals line value in TypeScript', () => {
  it.each(LINE_CASES)('$name', async (c) => {
    const [row] = await prisma.$queryRaw<Array<{ net: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT ${lineNetTotalSql(Prisma.sql`li`, Prisma.sql`'EGP'`)} AS net
      FROM (SELECT ${c.originalTotal}::numeric AS "originalTotal", ${c.discountedTotal}::numeric AS "discountedTotal", ${c.totalDiscount}::numeric AS "totalDiscount",
                   ${c.discountAllocations === null ? null : JSON.stringify(c.discountAllocations)}::jsonb AS "discountAllocations") li`);
    expect(row!.net === null ? null : Number(row!.net)).toBe(c.net === null ? null : Number(c.net));
  });

  it('reads a stored JSON null, an object and a text as unknown, without failing', async () => {
    for (const stored of ['null', '{}', '"x"', '5', '[[]]', '[{"allocatedAmountSet":5}]']) {
      const [row] = await prisma.$queryRaw<Array<{ net: Prisma.Decimal | null }>>(Prisma.sql`
        SELECT ${lineNetTotalSql(Prisma.sql`li`, Prisma.sql`'EGP'`)} AS net
        FROM (SELECT 200::numeric AS "originalTotal", 200::numeric AS "discountedTotal", 0::numeric AS "totalDiscount", ${stored}::jsonb AS "discountAllocations") li`);
      expect(row!.net).toBeNull();
    }
  });

  // The switch is read inside the fragment, so the refund rule is checked under a store that has it on.
  it.each(LINE_CASES)('refunds: $name', async (c) => {
    const ts = lineSales({ ...c, discountNet: true, order: { currencyCode: 'EGP' }, refundLines: c.refunds });
    const refunds = c.refunds.length > 0 ? Prisma.join(c.refunds.map((r) => Prisma.sql`(${r.quantity}::int, ${r.subtotal}::numeric, NULL::numeric, NULL::uuid)`)) : null;
    const storeId = '00000000-0000-4000-8000-0000000d15c0';
    const row = await prisma.$transaction(async (tx) => {
      await tx.store.create({ data: { id: storeId, shopifyShopId: 'line-value-parity', name: 'Parity', myshopifyDomain: 'line-value-parity.myshopify.com', currencyCode: 'EGP', ianaTimezone: 'UTC' } });
      await tx.storeFeatureFlag.create({ data: { storeId, key: 'order-discount-net', enabled: true } });
      const rows = await tx.$queryRaw<Array<{ refunds: Prisma.Decimal | null }>>(Prisma.sql`
        SELECT ${lineRefundSql({
          storeId, value: Prisma.sql`line.net`, quantity: Prisma.sql`${c.quantity}::int`, currentQuantity: Prisma.sql`${c.currentQuantity}::int`,
          refundedUnits: Prisma.sql`back.units`, refundedValue: Prisma.sql`back.value`, refunds: Prisma.sql`back`, before: Prisma.sql`-1::numeric`,
        })} AS refunds
        FROM (SELECT ${c.net}::numeric AS net) line
        LEFT JOIN (SELECT SUM(r.quantity) AS units, SUM(r."subtotal") AS value, ${refundReadabilitySql(storeId, Prisma.sql`r`)}
                   FROM (VALUES ${refunds ?? Prisma.sql`(NULL::int, NULL::numeric, NULL::numeric, NULL::uuid)`}) r(quantity, "subtotal", "tax", "refundId") WHERE r.quantity IS NOT NULL HAVING COUNT(*) > 0) back ON TRUE`);
      await tx.store.delete({ where: { id: storeId } });
      return rows[0]!;
    });
    expect(row.refunds === null ? null : Number(row.refunds)).toBe(ts.refunds);
  });

  // Every case is an order of one store with both switches on, read by one query as the product screens read it.
  it('without the tax in the price: every shared case', async () => {
    const storeId = '00000000-0000-4000-8000-0000000d15c1';
    const rows = await prisma.$transaction(async (tx) => {
      await tx.store.create({ data: { id: storeId, shopifyShopId: 'line-tax-parity', name: 'Parity', myshopifyDomain: 'line-tax-parity.myshopify.com', currencyCode: 'EGP', ianaTimezone: 'UTC' } });
      await tx.storeFeatureFlag.createMany({ data: [{ storeId, key: 'order-discount-net', enabled: true }, { storeId, key: 'sales-without-tax', enabled: true }] });
      const orders: string[] = [];
      for (const [i, c] of LINE_TAX_CASES.entries()) {
        const order = await tx.order.create({
          data: {
            storeId, shopifyOrderId: `tax-parity-${i}`, name: `#${i}`, shopifyCreatedAt: new Date('2026-03-05T12:00:00Z'), currencyCode: c.currencyCode ?? 'EGP', taxesIncluded: c.taxesIncluded, currentTotalTaxAmount: c.currentTotalTaxAmount,
            lineItems: { create: { shopifyLineItemId: `tax-parity-${i}`, title: c.name, quantity: c.quantity, currentQuantity: c.currentQuantity, originalTotal: c.originalTotal, discountedTotal: c.originalTotal, totalDiscount: 0, priceAfterDiscountsBeforeTax: c.shopifyLeft,
              ...(c.discountAllocations === null ? {} : { discountAllocations: c.discountAllocations as Prisma.InputJsonValue }), ...(c.taxLines === null ? {} : { taxLines: c.taxLines as Prisma.InputJsonValue }) } },
          },
          include: { lineItems: true },
        });
        orders.push(order.id);
        for (const [n, r] of c.refunds.entries())
          await tx.refund.create({ data: { orderId: order.id, shopifyRefundId: `tax-parity-${i}-${n}`, lineItems: { create: { orderLineItemId: order.lineItems[0]!.id, quantity: r.quantity, subtotal: r.subtotal, tax: r.tax } } } });
        if (c.otherRefund) await tx.refund.create({ data: { orderId: order.id, shopifyRefundId: `tax-parity-${i}-other` } });
      }
      const found = await tx.$queryRaw<Array<{ id: string; net: Prisma.Decimal | null; refunds: Prisma.Decimal | null }>>(Prisma.sql`
        WITH lines AS (
          SELECT li.*, ${lineValueSql({ storeId, line: Prisma.sql`li`, currencyCode: Prisma.sql`o."currencyCode"`, before: Prisma.sql`-1::numeric` })} AS net
          FROM "OrderLineItem" li INNER JOIN "Order" o ON o."id" = li."orderId" WHERE o."storeId" = ${storeId}::uuid
        ), back AS (
          SELECT r."orderLineItemId", SUM(r."quantity") AS units, SUM(r."subtotal") AS value, ${refundReadabilitySql(storeId, Prisma.sql`r`)}
          FROM "RefundLineItem" r INNER JOIN lines ON lines."id" = r."orderLineItemId" GROUP BY r."orderLineItemId"
        )
        SELECT lines."orderId" AS id, lines.net, ${lineRefundSql({
          storeId, value: Prisma.sql`lines.net`, quantity: Prisma.sql`lines."quantity"`, currentQuantity: Prisma.sql`lines."currentQuantity"`,
          refundedUnits: Prisma.sql`back.units`, refundedValue: Prisma.sql`back.value`, refunds: Prisma.sql`back`, before: Prisma.sql`-1::numeric`,
        })} AS refunds
        FROM lines LEFT JOIN back ON back."orderLineItemId" = lines."id"`);
      await tx.refundLineItem.deleteMany({ where: { refund: { order: { storeId } } } });
      await tx.refund.deleteMany({ where: { order: { storeId } } });
      await tx.orderLineItem.deleteMany({ where: { order: { storeId } } });
      await tx.order.deleteMany({ where: { storeId } });
      await tx.store.delete({ where: { id: storeId } });
      const byOrder = new Map(found.map((row) => [row.id, row]));
      return orders.map((id) => byOrder.get(id)!);
    }, { timeout: 30_000 });
    const number = (value: Prisma.Decimal | null) => (value === null ? null : Number(value));
    expect(rows.map((row, i) => [LINE_TAX_CASES[i]!.name, number(row.net), number(row.refunds)])).toEqual(
      LINE_TAX_CASES.map((c) => [c.name, c.net === null ? null : Number(c.net), lineSales({ ...taxRow(c), discountNet: true, withoutTax: true }).refunds]),
    );
  });
});
