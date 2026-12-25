import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { orderDiscountNetSql } from '../feature-flags/index.js';

/** The costs behind a unit margin are read over this window: long enough to be steady, short enough to follow price and cost changes. */
export const UNIT_MARGIN_DAYS = 90;
/** Net units a variant must have sold, with a known cost, before its margin per unit is trusted. */
export const MIN_UNITS_FOR_MARGIN = 5;

export interface VariantUnitContribution {
  variantId: string;
  /** (net product revenue − product cost) ÷ net units, over lines where both are known. Before shipping, fees and ads. */
  amount: number;
  netUnits: number;
}

const num = (v: Prisma.Decimal | string | number | bigint | null | undefined) => (v === null || v === undefined ? 0 : Number(v));

/** Read-only: what one unit of each variant leaves after its product cost (AHM-253). A variant with no costed sales is simply absent, and so is one with a line that waits to be rebuilt after a switch of the line rule: a margin over the lines that are done would be a part. */
export class InventoryMarginRepository {
  async unitContribution(storeId: string, currency: string, from: Date, to: Date): Promise<VariantUnitContribution[]> {
    const waiting = Prisma.sql`f."discountNet" <> ${orderDiscountNetSql(Prisma.sql`${storeId}::uuid`)}`;
    const rows = await prisma.$queryRaw<Array<{ variantId: string; contribution: Prisma.Decimal; netUnits: bigint }>>(Prisma.sql`
      SELECT f."variantId",
             SUM(f."revenueNet" - f."cogsNet") AS "contribution",
             SUM(f."unitsSold" - f."unitsRefunded") AS "netUnits"
      FROM "OrderLineEconomics" f
      JOIN "Order" o ON o."id" = f."orderId"
      LEFT JOIN "ProductEconomicsState" st ON st."storeId" = f."storeId"
      WHERE f."storeId" = ${storeId}::uuid
        AND f."variantId" IS NOT NULL
        AND f."currency" = ${currency}
        AND f."orderedAt" BETWEEN ${from} AND ${to}
        AND o."isTest" = FALSE AND o."cancelledAt" IS NULL
        AND (${waiting} OR (f."revenueNet" IS NOT NULL AND f."cogsNet" IS NOT NULL
          AND f."computedAt" >= CASE WHEN f."orderedAt" >= COALESCE(st."costsAffectedFrom", TIMESTAMP 'infinity') THEN st."costsChangedAt" ELSE TIMESTAMP 'epoch' END))
      GROUP BY f."variantId"
      HAVING SUM(f."unitsSold" - f."unitsRefunded") >= ${MIN_UNITS_FOR_MARGIN}
        AND COUNT(*) FILTER (WHERE ${waiting}) = 0`);
    return rows.map((r) => ({ variantId: r.variantId, amount: num(r.contribution) / num(r.netUnits), netUnits: num(r.netUnits) }));
  }
}
