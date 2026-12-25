import { describe, expect, it } from 'vitest';

import { Prisma } from '../../../../src/generated/prisma/client.js';
import { prisma } from '../../../../src/lib/prisma.js';
import { lineSales } from '../../../../src/modules/shopify/order/line-value.js';
import { lineNetTotalSql, lineRefundSql, refundReadabilitySql } from '../../../../src/modules/shopify/order/line-value.sql.js';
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
    const refunds = c.refunds.length > 0 ? Prisma.join(c.refunds.map((r) => Prisma.sql`(${r.quantity}::int, ${r.subtotal}::numeric)`)) : null;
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
        LEFT JOIN (SELECT SUM(r.quantity) AS units, SUM(r."subtotal") AS value, ${refundReadabilitySql(Prisma.sql`r`)}
                   FROM (VALUES ${refunds ?? Prisma.sql`(NULL::int, NULL::numeric)`}) r(quantity, "subtotal") WHERE r.quantity IS NOT NULL HAVING COUNT(*) > 0) back ON TRUE`);
      await tx.store.delete({ where: { id: storeId } });
      return rows[0]!;
    });
    expect(row.refunds === null ? null : Number(row.refunds)).toBe(ts.refunds);
  });
});
