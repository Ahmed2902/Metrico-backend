/**
 * The SQL side of `line-value.ts`: the same rule, for queries that add lines up in the database. The contract is
 * docs/ORDER_DISCOUNTS.md. Each fragment takes the reader's earlier expression as `before` and uses it, unchanged, while the
 * store's switch is off. With the switch on an unreadable line is NULL: a reader counts it and never turns it into 0.
 */
import { Prisma } from '../../../generated/prisma/client.js';
import { orderDiscountNetSql } from '../../feature-flags/index.js';
import { REFUND_ROUNDING_PER_ROW } from './line-value.js';

/**
 * `originalTotal` minus the allocations. The type and the text of every value are checked inside a CASE before anything is
 * expanded or cast, so a malformed stored value gives NULL and can never make the query fail.
 */
export const lineNetTotalSql = (line: Prisma.Sql, currencyCode: Prisma.Sql) => Prisma.sql`(
  SELECT CASE
    WHEN ${line}."originalTotal" IS NULL OR ${line}."originalTotal" < 0
      OR jsonb_typeof(${line}."discountAllocations") IS DISTINCT FROM 'array' THEN NULL
    WHEN COUNT(*) = 0 AND (${line}."totalDiscount" > 0 OR ${line}."discountedTotal" < ${line}."originalTotal") THEN NULL
    WHEN COUNT(*) <> COUNT(allocation.amount) OR SUM(allocation.amount) > ${line}."originalTotal" THEN NULL
    ELSE ${line}."originalTotal" - COALESCE(SUM(allocation.amount), 0)
  END
  FROM (
    SELECT CASE
      WHEN jsonb_typeof(item.value #> '{allocatedAmountSet,shopMoney,amount}') = 'string'
        AND item.value #>> '{allocatedAmountSet,shopMoney,amount}' ~ '^[0-9]{1,14}([.][0-9]{1,6})?$'
        AND item.value #>> '{allocatedAmountSet,shopMoney,currencyCode}' = ${currencyCode}
      THEN (item.value #>> '{allocatedAmountSet,shopMoney,amount}')::numeric
    END AS amount
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${line}."discountAllocations") = 'array' THEN ${line}."discountAllocations" ELSE '[]'::jsonb END) item(value)
  ) allocation)`;

/** The line after discounts for a store: the rule with the switch on, `before` with it off. `line` must be in scope as an alias of "OrderLineItem". */
export const lineValueSql = (input: { storeId: string; line: Prisma.Sql; currencyCode: Prisma.Sql; before: Prisma.Sql }) =>
  Prisma.sql`CASE WHEN ${orderDiscountNetSql(Prisma.sql`${input.storeId}::uuid`)} THEN ${lineNetTotalSql(input.line, input.currencyCode)} ELSE ${input.before} END`;

/** What a refund aggregate must select for `lineRefundSql`, beside its own units and value. `row` is an alias of "RefundLineItem". */
export const refundReadabilitySql = (row: Prisma.Sql) =>
  Prisma.sql`COUNT(*) AS refund_rows, COUNT(*) - COUNT(${row}."subtotal") AS refund_unread_rows`;

/** All the columns below come from one line and its (LEFT JOINed) refund aggregate. */
interface LineRefundColumns {
  /** The line's value from `lineValueSql`. */
  value: Prisma.Sql;
  quantity: Prisma.Sql;
  currentQuantity: Prisma.Sql;
  refundedUnits: Prisma.Sql;
  refundedValue: Prisma.Sql;
  /** Alias of the refund aggregate, for the two columns of `refundReadabilitySql`. */
  refunds: Prisma.Sql;
}

/** `lineRefund` plus the share of units removed without a refund, as `lineSales` works it out. Holds the same UNPROVEN ASSUMPTION; see there. */
const lineRefundRule = (c: LineRefundColumns) => {
  const value = Prisma.sql`${c.value}`;
  const refunded = Prisma.sql`COALESCE(${c.refundedValue}, 0)`;
  const rounding = Prisma.sql`(${REFUND_ROUNDING_PER_ROW}::numeric * COALESCE(${c.refunds}.refund_rows, 0))`;
  const removed = Prisma.sql`COALESCE(${value} * GREATEST(${c.quantity} - ${c.currentQuantity} - COALESCE(${c.refundedUnits}, 0), 0) / NULLIF(${c.quantity}, 0), 0)`;
  return Prisma.sql`CASE
    WHEN ${value} IS NULL OR COALESCE(${c.refunds}.refund_unread_rows, 0) > 0 THEN NULL
    WHEN ${c.refunds}.refund_rows > 0 AND ${c.refundedUnits} >= ${c.quantity} AND ABS(${refunded} - ${value}) <= ${rounding} THEN ${value}
    WHEN ${refunded} > ${value} + ${rounding} THEN NULL
    ELSE ${refunded} + LEAST(${removed}, GREATEST(${value} - ${refunded}, 0))
  END`;
};

/** What came off the line again for a store: the rule with the switch on, `before` with it off. */
export const lineRefundSql = (input: LineRefundColumns & { storeId: string; before: Prisma.Sql }) =>
  Prisma.sql`CASE WHEN ${orderDiscountNetSql(Prisma.sql`${input.storeId}::uuid`)} THEN ${lineRefundRule(input)} ELSE ${input.before} END`;
