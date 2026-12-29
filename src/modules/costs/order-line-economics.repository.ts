import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { currentLineRuleSql } from '../feature-flags/index.js';

export interface OrderLineEconomicsRow {
  storeId: string;
  orderId: string;
  orderLineItemId: string;
  productId: string | null;
  variantId: string | null;
  orderedAt: Date;
  currency: string;
  unitsSold: number;
  unitsRefunded: number;
  unitsReversed: number;
  revenueNet: number | null;
  cogsNet: number | null;
  computedAt: Date;
  /** The line rule the row was worked out with (docs/ORDER_DISCOUNTS.md, docs/SALES_WITHOUT_TAX.md). */
  discountNet: boolean;
  withoutTax: boolean;
  /** `revenueNet` is null because the line's tax is not read. */
  taxNotRead: boolean;
}

/**
 * An order's rows are usable only when every one of its lines has a row that is newer than the store's last cost change,
 * the order's last change and its newest refund, and was worked out with the rule the store's switch asks for. This predicate is the one definition of "fresh" for the sweep and for
 * the on-read top-up; reads of the facts themselves use the cheaper store-level cost check (see `freshFactsSql`).
 */
const NEEDS_REBUILD = Prisma.sql`
  (SELECT COUNT(*) FROM "OrderLineItem" l WHERE l."orderId" = o."id") <>
  (SELECT COUNT(*) FROM "OrderLineEconomics" f
    WHERE f."orderId" = o."id"
      AND ${currentLineRuleSql(Prisma.sql`f`, Prisma.sql`o."storeId"`)}
      AND f."computedAt" >= GREATEST(
        CASE WHEN o."shopifyCreatedAt" >= COALESCE(st."costsAffectedFrom", TIMESTAMP 'infinity') THEN st."costsChangedAt" ELSE TIMESTAMP 'epoch' END,
        o."updatedAt",
        COALESCE((SELECT MAX(r."updatedAt") FROM "Refund" r WHERE r."orderId" = o."id"), TIMESTAMP 'epoch')))
`;

export class OrderLineEconomicsRepository {
  /** Orders (newest first) whose rows are missing or older than an input that changed. */
  async ordersNeedingRebuild(input: { storeId?: string; from: Date; to?: Date; limit: number }) {
    return prisma.$queryRaw<Array<{ id: string; storeId: string }>>(Prisma.sql`
      SELECT o."id", o."storeId"
      FROM "Order" o
      LEFT JOIN "ProductEconomicsState" st ON st."storeId" = o."storeId"
      WHERE o."isTest" = false
        AND o."shopifyCreatedAt" >= ${input.from}
        ${input.to ? Prisma.sql`AND o."shopifyCreatedAt" <= ${input.to}` : Prisma.empty}
        ${input.storeId ? Prisma.sql`AND o."storeId" = ${input.storeId}::uuid` : Prisma.empty}
        AND EXISTS (SELECT 1 FROM "OrderLineItem" l WHERE l."orderId" = o."id")
        AND ${NEEDS_REBUILD}
      ORDER BY o."shopifyCreatedAt" DESC
      LIMIT ${input.limit}
    `);
  }

  /**
   * Replaces the rows of the given orders in one transaction, so a reader never sees half an order. When it replaces rows of
   * the other line rule (a rebuild after a switch), cached answers that say "being recalculated" are dropped with them.
   */
  async replace(storeId: string, orderIds: string[], rows: OrderLineEconomicsRow[]) {
    await prisma.$transaction(async (tx) => {
      const other = rows.length > 0 ? await tx.orderLineEconomics.count({ where: { storeId, orderId: { in: orderIds }, NOT: { discountNet: rows[0]!.discountNet, withoutTax: rows[0]!.withoutTax } } }) : 0;
      await tx.orderLineEconomics.deleteMany({ where: { storeId, orderId: { in: orderIds } } });
      if (rows.length > 0) await tx.orderLineEconomics.createMany({ data: rows });
      if (other > 0)
        await tx.$executeRaw`
          INSERT INTO "StoreDataRevision" ("storeId", revision) VALUES (${storeId}::uuid, 1)
          ON CONFLICT ("storeId") DO UPDATE SET revision = "StoreDataRevision".revision + 1`;
    });
  }

  /**
   * A cost input changed from `affectedFrom` on: rows of orders placed then or later, computed before `at`, are stale.
   * `costsAffectedFrom` only moves earlier, so an order that was never rebuilt after an earlier change stays covered.
   */
  async touchCosts(storeId: string, at: Date, affectedFrom: Date, client: Pick<typeof prisma, '$executeRaw'> = prisma) {
    await client.$executeRaw`
      INSERT INTO "ProductEconomicsState" ("storeId", "costsChangedAt", "costsAffectedFrom")
      VALUES (${storeId}::uuid, ${at}, ${affectedFrom})
      ON CONFLICT ("storeId") DO UPDATE SET
        "costsChangedAt" = GREATEST("ProductEconomicsState"."costsChangedAt", EXCLUDED."costsChangedAt"),
        "costsAffectedFrom" = LEAST("ProductEconomicsState"."costsAffectedFrom", EXCLUDED."costsAffectedFrom")`;
    // Wake the sweep soon: the rows from the affected date on are stale now.
    await client.$executeRaw`SELECT metrico_schedule_work('productEconomics', CURRENT_TIMESTAMP + INTERVAL '10 seconds')`;
  }
}

export const orderLineEconomicsRepository = new OrderLineEconomicsRepository();

/** For whoever changes what a unit costs outside this module: the stock orders. */
export const productCostsChanged = (storeId: string, from: Date, client?: Pick<typeof prisma, '$executeRaw'>) => orderLineEconomicsRepository.touchCosts(storeId, new Date(), from, client);
