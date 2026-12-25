import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { currentLineRuleSql, orderDiscountNetSql, salesWithoutTaxSql } from '../feature-flags/index.js';
import { lineNetTotalSql, lineNetWithoutTaxSql } from '../shopify/index.js';

/** Orders a code must have on one product before it is judged. */
export const MIN_DISCOUNT_ORDERS = 10;

/** One discount code on one product over a window: what the orders brought in, what the goods cost, and what was given away. */
export interface DiscountGroup {
  code: string;
  productId: string;
  productName: string;
  orders: number;
  /** Net units (sold minus refunded) on lines whose product cost is known. */
  units: number;
  /** Net revenue of the lines whose product cost is known. */
  revenue: number;
  /** Product cost of those lines. */
  cogs: number;
  /** Discount given on those lines, for the units kept. */
  discount: number;
  knownLines: number;
  unknownLines: number;
  /** Of `unknownLines`, those whose net revenue cannot be read (docs/ORDER_DISCOUNTS.md). With the store's switch off they are left out, so this is 0. */
  unreadableLines: number;
}

const num = (v: Prisma.Decimal | string | number | bigint | null | undefined) => (v === null || v === undefined ? 0 : Number(v));

/**
 * Read-only: orders that used exactly one discount code, grouped by code and product (AHM-255). An order with two codes cannot say
 * which one cost what, and an automatic discount has no code, so neither is included.
 */
export class DiscountEconomicsRepository {
  async groups(storeId: string, currency: string, from: Date, to: Date): Promise<DiscountGroup[]> {
    const switchedOn = orderDiscountNetSql(Prisma.sql`${storeId}::uuid`);
    // A group with a line that waits to be rebuilt after a switch of the line rule is left out: the lines that are done are only a part of it.
    const waiting = Prisma.sql`NOT ${currentLineRuleSql(Prisma.sql`f`, Prisma.sql`${storeId}::uuid`)}`;
    // A line counts when its revenue and its cost are both known. The discount is what the line's own net value leaves off the price, so revenue plus discount is the list price again.
    const known = Prisma.sql`f."cogsNet" IS NOT NULL AND f."revenueNet" IS NOT NULL`;
    // Without tax the revenue is, so the discount is taken without it too, in the share the line itself has. A line that was given away has no share: its whole price was the discount.
    const paid = lineNetTotalSql(Prisma.sql`li`, Prisma.sql`o."currencyCode"`);
    const share = Prisma.sql`CASE WHEN ${salesWithoutTaxSql(Prisma.sql`${storeId}::uuid`)} THEN COALESCE(${lineNetWithoutTaxSql(Prisma.sql`li`, Prisma.sql`o."currencyCode"`)} / NULLIF(${paid}, 0), 1) ELSE 1 END`;
    const discount = Prisma.sql`CASE WHEN ${switchedOn} THEN (li."originalTotal" - ${paid}) * ${share} ELSE COALESCE(li."totalDiscount", 0) END`;
    const rows = await prisma.$queryRaw<
      Array<{ code: string; productId: string; productName: string | null; orders: bigint; units: bigint | null; revenue: Prisma.Decimal | null; cogs: Prisma.Decimal | null; discount: Prisma.Decimal | null; knownLines: bigint; unknownLines: bigint; unreadableLines: bigint }>
    >(Prisma.sql`
      SELECT o."discountCodes"[1] AS "code",
             f."productId",
             MAX(p."title") AS "productName",
             COUNT(DISTINCT o."id") AS "orders",
             SUM(f."unitsSold" - f."unitsRefunded") FILTER (WHERE ${known}) AS "units",
             SUM(f."revenueNet") FILTER (WHERE ${known}) AS "revenue",
             SUM(f."cogsNet") FILTER (WHERE ${known}) AS "cogs",
             SUM((${discount}) * (f."unitsSold" - f."unitsRefunded")::numeric / NULLIF(f."unitsSold", 0)) FILTER (WHERE ${known}) AS "discount",
             COUNT(*) FILTER (WHERE ${known}) AS "knownLines",
             COUNT(*) FILTER (WHERE NOT (${known})) AS "unknownLines",
             COUNT(*) FILTER (WHERE f."revenueNet" IS NULL) AS "unreadableLines"
      FROM "OrderLineEconomics" f
      JOIN "Order" o ON o."id" = f."orderId"
      JOIN "OrderLineItem" li ON li."id" = f."orderLineItemId"
      LEFT JOIN "Product" p ON p."id" = f."productId"
      LEFT JOIN "ProductEconomicsState" st ON st."storeId" = f."storeId"
      WHERE f."storeId" = ${storeId}::uuid
        AND f."productId" IS NOT NULL
        AND f."currency" = ${currency}
        AND f."orderedAt" BETWEEN ${from} AND ${to}
        AND cardinality(o."discountCodes") = 1 AND o."discountCodes"[1] <> ''
        AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
        AND (${waiting} OR ((f."revenueNet" IS NOT NULL OR ${switchedOn})
          AND f."computedAt" >= CASE WHEN f."orderedAt" >= COALESCE(st."costsAffectedFrom", TIMESTAMP 'infinity') THEN st."costsChangedAt" ELSE TIMESTAMP 'epoch' END))
      GROUP BY o."discountCodes"[1], f."productId"
      HAVING COUNT(DISTINCT o."id") >= ${MIN_DISCOUNT_ORDERS} AND COUNT(*) FILTER (WHERE ${waiting}) = 0
      ORDER BY COUNT(DISTINCT o."id") DESC
      LIMIT 200`);
    return rows.map((r) => ({
      code: r.code,
      productId: r.productId,
      productName: r.productName ?? 'this product',
      orders: Number(r.orders),
      units: num(r.units),
      revenue: num(r.revenue),
      cogs: num(r.cogs),
      discount: num(r.discount),
      knownLines: Number(r.knownLines),
      unknownLines: Number(r.unknownLines),
      unreadableLines: Number(r.unreadableLines),
    }));
  }
}
