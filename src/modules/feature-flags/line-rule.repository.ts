import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { ORDER_DISCOUNT_NET, SALES_WITHOUT_TAX } from './feature-flags.js';

/**
 * How a store's order lines are valued. Two switches, one answer: the tax belongs to the line after all discounts, so
 * `withoutTax` is only ever true together with `discountNet`, whatever the two rows say.
 */
export interface LineRule {
  /** After every line and order discount (docs/ORDER_DISCOUNTS.md). */
  discountNet: boolean;
  /** And without the tax that is inside the prices (docs/SALES_WITHOUT_TAX.md). */
  withoutTax: boolean;
}

/**
 * The line rule of a store for a TypeScript reader, read once per call. Unlike `isEnabled`, a failed read throws: falling back
 * to "off" would show the old revenue beside figures that already use the new rule.
 */
export async function lineRuleOf(storeId: string): Promise<LineRule> {
  const rows = await prisma.storeFeatureFlag.findMany({
    where: { storeId, key: { in: [ORDER_DISCOUNT_NET, SALES_WITHOUT_TAX] }, enabled: true },
    select: { key: true },
  });
  const on = new Set(rows.map((row) => row.key));
  const discountNet = on.has(ORDER_DISCOUNT_NET);
  return { discountNet, withoutTax: discountNet && on.has(SALES_WITHOUT_TAX) };
}

/** Only whether the line rule is in force, for a reader that never values a line itself. */
export const orderDiscountNetEnabled = async (storeId: string): Promise<boolean> => (await lineRuleOf(storeId)).discountNet;

/** The same two answers inside a query. `storeId` is a trusted parameter or a column of a row already scoped to its store. */
export const orderDiscountNetSql = (storeId: Prisma.Sql) => Prisma.sql`EXISTS (
  SELECT 1 FROM "StoreFeatureFlag" discount_flag
  WHERE discount_flag."storeId" = ${storeId} AND discount_flag."key" = ${ORDER_DISCOUNT_NET} AND discount_flag."enabled")`;

export const salesWithoutTaxSql = (storeId: Prisma.Sql) => Prisma.sql`(${orderDiscountNetSql(storeId)} AND EXISTS (
  SELECT 1 FROM "StoreFeatureFlag" tax_flag
  WHERE tax_flag."storeId" = ${storeId} AND tax_flag."key" = ${SALES_WITHOUT_TAX} AND tax_flag."enabled"))`;

/** Whether a stored "OrderLineEconomics" row (`fact` is its alias) was worked out with the rule the store asks for now. */
export const currentLineRuleSql = (fact: Prisma.Sql, storeId: Prisma.Sql) =>
  Prisma.sql`(${fact}."discountNet" = ${orderDiscountNetSql(storeId)} AND ${fact}."withoutTax" = ${salesWithoutTaxSql(storeId)})`;
