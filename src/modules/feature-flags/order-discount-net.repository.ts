import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { ORDER_DISCOUNT_NET } from './feature-flags.js';

/**
 * The store's `order-discount-net` switch for a TypeScript reader, read once per call. Unlike `isEnabled`, a failed read
 * throws: falling back to "off" would show the old revenue beside figures that already use the new rule.
 */
export async function orderDiscountNetEnabled(storeId: string): Promise<boolean> {
  const row = await prisma.storeFeatureFlag.findUnique({
    where: { storeId_key: { storeId, key: ORDER_DISCOUNT_NET } },
    select: { enabled: true },
  });
  return row?.enabled === true;
}

/** The same switch inside a query. `storeId` is a trusted parameter or a column of a row already scoped to its store. */
export const orderDiscountNetSql = (storeId: Prisma.Sql) => Prisma.sql`EXISTS (
  SELECT 1 FROM "StoreFeatureFlag" discount_flag
  WHERE discount_flag."storeId" = ${storeId} AND discount_flag."key" = ${ORDER_DISCOUNT_NET} AND discount_flag."enabled")`;
