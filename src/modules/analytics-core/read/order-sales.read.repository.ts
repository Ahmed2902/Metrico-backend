import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { lineRefundSql, lineValueSql, refundReadabilitySql } from '../../shopify/index.js';
import { dateWindow } from '../../../lib/store-dates.js';
import type { OrderSalesRow } from '../metrics/order-sales.js';

export interface OrderSalesInput {
  storeId: string;
  currency: string;
  timeZone: string;
  currentFrom: Date;
  currentTo: Date;
  comparisonFrom: Date;
  comparisonTo: Date;
}

const inside = (from: Date, to: Date) => Prisma.sql`(o."processedAt" BETWEEN ${from} AND ${to} OR (o."processedAt" IS NULL AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to}))`;

/**
 * What the placed orders sold, per store day and kind of customer, by the same line rule as Money (`line-value.sql.ts`): after
 * discounts, without the VAT and the shipping. An order whose lines cannot be read is counted, never added as 0. So is an order
 * with money given back that sits on no line, because its net is not known.
 */
export async function readOrderSales(input: OrderSalesInput): Promise<OrderSalesRow[]> {
  const rows = await prisma.$queryRaw<Array<{ period: OrderSalesRow['period']; segment: OrderSalesRow['segment']; day: string; orders: bigint; sales: Prisma.Decimal; unread_sales: bigint; net: Prisma.Decimal; unread_net: bigint }>>(Prisma.sql`
    WITH placed AS (
      SELECT o."id",
        CASE WHEN ${inside(input.currentFrom, input.currentTo)} THEN 'CURRENT' ELSE 'COMPARISON' END AS period,
        CASE WHEN o."customerJourneyReady" IS NOT TRUE THEN 'UNKNOWN' WHEN o."customerOrderIndex" = 1 THEN 'NEW' WHEN o."customerOrderIndex" > 1 THEN 'RETURNING' ELSE 'UNKNOWN' END AS segment,
        to_char((COALESCE(o."processedAt", o."shopifyCreatedAt") AT TIME ZONE 'UTC' AT TIME ZONE ${input.timeZone})::date, 'YYYY-MM-DD') AS day
      FROM "Order" o
      WHERE o."storeId" = ${input.storeId}::uuid AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${input.currency}
        AND (${inside(input.currentFrom, input.currentTo)} OR ${inside(input.comparisonFrom, input.comparisonTo)})
    ),
    lines AS (
      SELECT li."id", li."orderId", li."quantity", li."currentQuantity",
        ${lineValueSql({ storeId: input.storeId, line: Prisma.sql`li`, currencyCode: Prisma.sql`${input.currency}`, before: Prisma.sql`COALESCE(li."discountedTotal", 0)` })} AS value
      FROM "OrderLineItem" li INNER JOIN placed ON placed."id" = li."orderId"
    ),
    returned AS (
      SELECT rli."orderLineItemId", COALESCE(SUM(rli."quantity"), 0) AS refunded_units, COALESCE(SUM(rli."subtotal"), 0) AS refunds,
        ${refundReadabilitySql(input.storeId, Prisma.sql`rli`)}
      FROM "RefundLineItem" rli INNER JOIN lines ON lines."id" = rli."orderLineItemId"
      GROUP BY rli."orderLineItemId"
    ),
    worth AS (
      SELECT lines."orderId", lines.value,
        ${lineRefundSql({
          storeId: input.storeId, value: Prisma.sql`lines.value`, quantity: Prisma.sql`lines."quantity"`, currentQuantity: Prisma.sql`lines."currentQuantity"`,
          refundedUnits: Prisma.sql`returned.refunded_units`, refundedValue: Prisma.sql`returned.refunds`, refunds: Prisma.sql`returned`,
          before: Prisma.sql`LEAST(lines.value, GREATEST(COALESCE(returned.refunds, 0), lines.value * GREATEST(lines."quantity" - lines."currentQuantity", 0) / NULLIF(lines."quantity", 0), 0))`,
        })} AS back
      FROM lines LEFT JOIN returned ON returned."orderLineItemId" = lines."id"
    ),
    per_order AS (
      SELECT "orderId", CASE WHEN COUNT(*) = COUNT(value) THEN SUM(value) END AS sales, CASE WHEN COUNT(*) = COUNT(value - back) THEN SUM(value - back) END AS net
      FROM worth GROUP BY "orderId"
    ),
    unplaced AS (
      SELECT DISTINCT r."orderId" FROM "Refund" r INNER JOIN placed ON placed."id" = r."orderId"
      WHERE r."totalRefunded" IS DISTINCT FROM 0 AND NOT EXISTS (SELECT 1 FROM "RefundLineItem" part WHERE part."refundId" = r."id")
    ),
    sold AS (
      -- An order without any line sold nothing, as in Money.
      SELECT placed.period, placed.segment, placed.day,
        CASE WHEN per_order."orderId" IS NULL THEN 0 ELSE per_order.sales END AS sales,
        CASE WHEN unplaced."orderId" IS NOT NULL THEN NULL WHEN per_order."orderId" IS NULL THEN 0 ELSE per_order.net END AS net
      FROM placed LEFT JOIN per_order ON per_order."orderId" = placed."id" LEFT JOIN unplaced ON unplaced."orderId" = placed."id"
    )
    SELECT period, segment, day, COUNT(*) AS orders, COALESCE(SUM(sales), 0) AS sales, COUNT(*) - COUNT(sales) AS unread_sales, COALESCE(SUM(net), 0) AS net, COUNT(*) - COUNT(net) AS unread_net
    FROM sold GROUP BY period, segment, day
  `);
  return rows.map((row) => ({ period: row.period, segment: row.segment, day: row.day, orders: Number(row.orders), sales: Number(row.sales), unreadSales: Number(row.unread_sales), net: Number(row.net), unreadNet: Number(row.unread_net) }));
}

type Days = { from: string; to: string };

/** The same for store-local days. Without a period to compare with, no row is a comparison row. */
export function readOrderSalesOfDays(storeId: string, store: { currencyCode: string; ianaTimezone: string }, current: Days, comparison: Days | null = null): Promise<OrderSalesRow[]> {
  const now = dateWindow(current.from, current.to, store.ianaTimezone);
  const before = comparison ? dateWindow(comparison.from, comparison.to, store.ianaTimezone) : now;
  return readOrderSales({
    storeId, currency: store.currencyCode, timeZone: store.ianaTimezone,
    currentFrom: now.instantFrom, currentTo: now.instantTo, comparisonFrom: before.instantFrom, comparisonTo: before.instantTo,
  });
}
