import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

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
}

const num = (v: Prisma.Decimal | string | number | bigint | null | undefined) => (v === null || v === undefined ? 0 : Number(v));

/**
 * Read-only: orders that used exactly one discount code, grouped by code and product (AHM-255). An order with two codes cannot say
 * which one cost what, and an automatic discount has no code, so neither is included.
 */
export class DiscountEconomicsRepository {
  async groups(storeId: string, currency: string, from: Date, to: Date): Promise<DiscountGroup[]> {
    const rows = await prisma.$queryRaw<
      Array<{ code: string; productId: string; productName: string | null; orders: bigint; units: bigint | null; revenue: Prisma.Decimal | null; cogs: Prisma.Decimal | null; discount: Prisma.Decimal | null; knownLines: bigint; unknownLines: bigint }>
    >(Prisma.sql`
      SELECT o."discountCodes"[1] AS "code",
             f."productId",
             MAX(p."title") AS "productName",
             COUNT(DISTINCT o."id") AS "orders",
             SUM(f."unitsSold" - f."unitsRefunded") FILTER (WHERE f."cogsNet" IS NOT NULL) AS "units",
             SUM(f."revenueNet") FILTER (WHERE f."cogsNet" IS NOT NULL) AS "revenue",
             SUM(f."cogsNet") AS "cogs",
             SUM(COALESCE(li."totalDiscount", 0) * (f."unitsSold" - f."unitsRefunded")::numeric / NULLIF(f."unitsSold", 0)) FILTER (WHERE f."cogsNet" IS NOT NULL) AS "discount",
             COUNT(*) FILTER (WHERE f."cogsNet" IS NOT NULL) AS "knownLines",
             COUNT(*) FILTER (WHERE f."cogsNet" IS NULL) AS "unknownLines"
      FROM "OrderLineEconomics" f
      JOIN "Order" o ON o."id" = f."orderId"
      JOIN "OrderLineItem" li ON li."id" = f."orderLineItemId"
      LEFT JOIN "Product" p ON p."id" = f."productId"
      LEFT JOIN "ProductEconomicsState" st ON st."storeId" = f."storeId"
      WHERE f."storeId" = ${storeId}::uuid
        AND f."productId" IS NOT NULL
        AND f."currency" = ${currency}
        AND f."revenueNet" IS NOT NULL
        AND f."orderedAt" BETWEEN ${from} AND ${to}
        AND cardinality(o."discountCodes") = 1 AND o."discountCodes"[1] <> ''
        AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
        AND f."computedAt" >= CASE WHEN f."orderedAt" >= COALESCE(st."costsAffectedFrom", TIMESTAMP 'infinity') THEN st."costsChangedAt" ELSE TIMESTAMP 'epoch' END
      GROUP BY o."discountCodes"[1], f."productId"
      HAVING COUNT(DISTINCT o."id") >= ${MIN_DISCOUNT_ORDERS}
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
    }));
  }
}
