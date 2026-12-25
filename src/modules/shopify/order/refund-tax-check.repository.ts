import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { lineNetTotalSql, lineTaxSql, refundTestableSql, refundWithoutItsTaxSql } from './line-value.sql.js';

/**
 * The refunded lines of a store's orders with tax in their prices, since a day: how many can show whether a refund's value holds
 * the tax, and how many show that it does not (docs/SALES_WITHOUT_TAX.md). The same two tests as the line rule. It starts from
 * the refunds, so it reads only the lines that have one.
 */
export async function refundTaxCheck(storeId: string, since: Date): Promise<{ checked: number; contradicting: number }> {
  const line = {
    paid: Prisma.sql`one.paid`, tax: Prisma.sql`one.tax`, refundRows: Prisma.sql`one.refund_rows`, refundUnits: Prisma.sql`one.refund_units`,
    refundValue: Prisma.sql`one.refund_value`, refundTax: Prisma.sql`one.refund_tax`, quantity: Prisma.sql`one.quantity`, currencyCode: Prisma.sql`one.currency`,
  };
  const [row] = await prisma.$queryRaw<Array<{ checked: bigint; contradicting: bigint }>>(Prisma.sql`
    WITH refunded AS (
      SELECT rl."orderLineItemId" AS id, o."currencyCode" AS currency, COUNT(*) AS refund_rows, SUM(rl."quantity") AS refund_units,
        SUM(rl."subtotal") AS refund_value, SUM(rl."tax") AS refund_tax,
        COUNT(*) FILTER (WHERE rl."subtotal" IS NULL OR rl."tax" IS NULL OR rl."tax" NOT BETWEEN 0 AND rl."subtotal") AS unread_rows
      FROM "Order" o
      INNER JOIN "Refund" r ON r."orderId" = o."id"
      INNER JOIN "RefundLineItem" rl ON rl."refundId" = r."id"
      WHERE o."storeId" = ${storeId}::uuid AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."shopifyCreatedAt" >= ${since} AND o."taxesIncluded" = TRUE
      GROUP BY rl."orderLineItemId", o."currencyCode"
    ), one AS (
      SELECT refunded.*, li."quantity" AS quantity, ${lineNetTotalSql(Prisma.sql`li`, Prisma.sql`refunded.currency`)} AS paid, ${lineTaxSql(Prisma.sql`li`, Prisma.sql`refunded.currency`)} AS tax
      FROM refunded INNER JOIN "OrderLineItem" li ON li."id" = refunded.id
      WHERE refunded.unread_rows = 0
    )
    SELECT COUNT(*) AS checked, COUNT(*) FILTER (WHERE ${refundWithoutItsTaxSql(line)}) AS contradicting
    FROM one
    WHERE one.tax <= one.paid AND ${refundTestableSql(line)}`);
  return { checked: Number(row?.checked ?? 0), contradicting: Number(row?.contradicting ?? 0) };
}
