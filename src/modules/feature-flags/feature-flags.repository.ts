import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { ORDER_DISCOUNT_NET, SALES_WITHOUT_TAX, type FlagRow } from './feature-flags.js';

export class FeatureFlagRepository {
  list(storeId: string): Promise<FlagRow[]> {
    return prisma.storeFeatureFlag.findMany({
      where: { storeId },
      select: { key: true, enabled: true },
    });
  }

  /**
   * How many of the store's orders since a day have tax that was not read: the order does not say whether its prices hold tax
   * (and has tax, a refund or a removed unit, so it matters), or they do and a line, a refund or the shipping has no tax amount.
   */
  async ordersWithUnreadTax(storeId: string, since: Date): Promise<{ orders: number; unread: number }> {
    const [row] = await prisma.$queryRaw<Array<{ orders: bigint; unread: bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS orders, COUNT(*) FILTER (WHERE CASE
        WHEN o."taxesIncluded" = FALSE THEN FALSE
        WHEN o."taxesIncluded" IS NULL THEN o."currentTotalTaxAmount" IS DISTINCT FROM 0
          OR EXISTS (SELECT 1 FROM "Refund" r WHERE r."orderId" = o."id")
          OR EXISTS (SELECT 1 FROM "OrderLineItem" li WHERE li."orderId" = o."id" AND li."currentQuantity" <> li."quantity")
        ELSE (COALESCE(o."currentShippingAmount", 0) <> 0 AND o."currentShippingTaxAmount" IS NULL)
          OR EXISTS (SELECT 1 FROM "OrderLineItem" li WHERE li."orderId" = o."id" AND jsonb_typeof(li."taxLines") IS DISTINCT FROM 'array')
          OR EXISTS (SELECT 1 FROM "Refund" r INNER JOIN "RefundLineItem" rl ON rl."refundId" = r."id" WHERE r."orderId" = o."id" AND rl."tax" IS NULL)
        END) AS unread
      FROM "Order" o
      WHERE o."storeId" = ${storeId}::uuid AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."shopifyCreatedAt" >= ${since}`);
    return { orders: Number(row?.orders ?? 0), unread: Number(row?.unread ?? 0) };
  }

  /**
   * Switches on the discount rule and sales without tax together, with their audit entries and no person behind them. False, and
   * nothing is written, when either was decided before: sales without tax either way, or the discount rule switched off.
   */
  async startSalesWithoutTax(storeId: string): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      // The store's row is locked, so two passes cannot both find it undecided.
      await tx.$queryRaw`SELECT 1 FROM "Store" WHERE "id" = ${storeId}::uuid FOR UPDATE`;
      const rows = await tx.storeFeatureFlag.findMany({ where: { storeId, key: { in: [ORDER_DISCOUNT_NET, SALES_WITHOUT_TAX] } }, select: { key: true, enabled: true } });
      const discount = rows.find((row) => row.key === ORDER_DISCOUNT_NET);
      if (discount?.enabled === false || rows.some((row) => row.key === SALES_WITHOUT_TAX)) return false;
      for (const key of discount ? [SALES_WITHOUT_TAX] : [ORDER_DISCOUNT_NET, SALES_WITHOUT_TAX]) {
        await tx.storeFeatureFlag.create({ data: { storeId, key, enabled: true, updatedByUserId: null } });
        await tx.storeFeatureFlagAudit.create({ data: { storeId, key, previous: null, next: true, actorUserId: null } });
      }
      return true;
    });
  }

  /** Writes the flag and its audit entry together; the audit never exists without the change. */
  async set(storeId: string, key: string, enabled: boolean, actorUserId: string | null) {
    return prisma.$transaction(async (tx) => {
      const current = await tx.storeFeatureFlag.findUnique({
        where: { storeId_key: { storeId, key } },
        select: { enabled: true },
      });
      await tx.storeFeatureFlag.upsert({
        where: { storeId_key: { storeId, key } },
        create: { storeId, key, enabled, updatedByUserId: actorUserId },
        update: { enabled, updatedByUserId: actorUserId },
      });
      await tx.storeFeatureFlagAudit.create({
        data: { storeId, key, previous: current?.enabled ?? null, next: enabled, actorUserId },
      });
      return { previous: current?.enabled ?? null, next: enabled };
    });
  }
}
