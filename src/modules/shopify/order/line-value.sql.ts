/**
 * The SQL side of `line-value.ts`: the same rule, for queries that add lines up in the database. The contract is
 * docs/ORDER_DISCOUNTS.md and docs/SALES_WITHOUT_TAX.md. Each fragment takes the reader's earlier expression as `before` and uses it, unchanged, while the
 * store's switch is off. With the switch on an unreadable line is NULL: a reader counts it and never turns it into 0.
 */
import { Prisma } from '../../../generated/prisma/client.js';
import { orderDiscountNetSql, salesWithoutTaxSql } from '../../feature-flags/index.js';
import { REFUND_ROUNDING_PER_ROW, THOUSANDTH_CURRENCIES, WHOLE_UNIT_CURRENCIES } from './line-value.js';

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

/** `lineTax` of line-value.ts: the sum of the line's own tax lines, NULL when one cannot be read. */
export const lineTaxSql = (line: Prisma.Sql, currencyCode: Prisma.Sql) => Prisma.sql`(
  SELECT CASE
    WHEN jsonb_typeof(${line}."taxLines") IS DISTINCT FROM 'array' OR COUNT(*) <> COUNT(tax_line.amount) THEN NULL
    ELSE COALESCE(SUM(tax_line.amount), 0)
  END
  FROM (
    SELECT CASE
      WHEN jsonb_typeof(item.value #> '{priceSet,shopMoney,amount}') = 'string'
        AND item.value #>> '{priceSet,shopMoney,amount}' ~ '^[0-9]{1,14}([.][0-9]{1,6})?$'
        AND item.value #>> '{priceSet,shopMoney,currencyCode}' = ${currencyCode}
      THEN (item.value #>> '{priceSet,shopMoney,amount}')::numeric
    END AS amount
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${line}."taxLines") = 'array' THEN ${line}."taxLines" ELSE '[]'::jsonb END) item(value)
  ) tax_line)`;

const cents = (count: Prisma.Sql) => Prisma.sql`(${REFUND_ROUNDING_PER_ROW}::numeric * (${count}))`;

interface RefundAgainstLine {
  /** After all discounts, with the tax inside, and that tax. */
  paid: Prisma.Sql;
  tax: Prisma.Sql;
  refundRows: Prisma.Sql;
  refundUnits: Prisma.Sql;
  refundValue: Prisma.Sql;
  refundTax: Prisma.Sql;
  quantity: Prisma.Sql;
  currencyCode: Prisma.Sql;
}

/** Whether the refunds of a line can show whether their value holds the tax. Rule 2 of `contradicted`, first half. */
export const refundTestableSql = (r: RefundAgainstLine) => {
  const noise = Prisma.sql`((CASE WHEN ${r.currencyCode} IN (${Prisma.join(WHOLE_UNIT_CURRENCIES)}) THEN 1::numeric
    WHEN ${r.currencyCode} IN (${Prisma.join(THOUSANDTH_CURRENCIES)}) THEN 0.001 ELSE 0.01 END) * 2 * (${r.refundRows}))`;
  return Prisma.sql`(${r.refundUnits} > 0 AND ${r.refundUnits} <= ${r.quantity} AND ${r.refundTax} > ${noise} AND ${r.tax} * ${r.refundUnits} > ${noise} * ${r.quantity})`;
};

/** Rule 2 of `contradicted`, second half: the value sits on the share without tax. Only read where the line is testable. */
export const refundWithoutItsTaxSql = (r: RefundAgainstLine) =>
  Prisma.sql`(ABS(${r.refundValue} * ${r.quantity} - (${r.paid} - ${r.tax}) * ${r.refundUnits}) <= ABS(${r.refundValue} * ${r.quantity} - ${r.paid} * ${r.refundUnits}))`;

const step = (line: Prisma.Sql, currencyCode: Prisma.Sql): RefundAgainstLine => ({
  paid: Prisma.sql`tax_step.paid`, tax: Prisma.sql`tax_step.tax`, refundRows: Prisma.sql`tax_step.refund_rows`, refundUnits: Prisma.sql`tax_step.refund_units`,
  refundValue: Prisma.sql`tax_step.refund_value`, refundTax: Prisma.sql`tax_step.refund_tax`, quantity: Prisma.sql`${line}."quantity"`, currencyCode,
});

/**
 * `net` of `lineWorth` with the tax taken out: `taxInside` and `contradicted` of line-value.ts, step by step. It reads the order
 * and the refunds of the line by itself, so a reader only names its line. OFFSET 0 keeps each step worked out once.
 */
export const lineNetWithoutTaxSql = (line: Prisma.Sql, currencyCode: Prisma.Sql) => Prisma.sql`(
  SELECT CASE
    WHEN tax_step.paid IS NULL OR tax_step.tax IS NULL OR tax_step.tax > tax_step.paid THEN NULL
    WHEN tax_step.unread_rows > 0 THEN tax_step.paid - tax_step.tax
    WHEN tax_step.refund_tax > tax_step.tax + ${cents(Prisma.sql`tax_step.refund_rows + 1`)} THEN NULL
    WHEN ${refundTestableSql(step(line, currencyCode))} AND ${refundWithoutItsTaxSql(step(line, currencyCode))} THEN NULL
    WHEN ${line}."priceAfterDiscountsBeforeTax" IS NOT NULL AND ${line}."quantity" > 0 AND ${line}."currentQuantity" <= ${line}."quantity" - tax_step.refund_units
      AND ABS((tax_step.paid - tax_step.tax) * ${line}."currentQuantity" / NULLIF(${line}."quantity", 0) - ${line}."priceAfterDiscountsBeforeTax")
        > ${cents(Prisma.sql`tax_step.refund_rows + 1 + CASE WHEN ${line}."currentQuantity" < ${line}."quantity" - tax_step.refund_units THEN 1 ELSE 0 END`)} THEN NULL
    ELSE tax_step.paid - tax_step.tax
  END
  FROM (
    SELECT ${lineNetTotalSql(line, currencyCode)} AS paid,
      CASE
        WHEN tax_order."taxesIncluded" THEN ${lineTaxSql(line, currencyCode)}
        WHEN tax_order."taxesIncluded" = FALSE THEN 0
        WHEN tax_order."currentTotalTaxAmount" = 0 AND ${line}."currentQuantity" = ${line}."quantity"
          AND NOT EXISTS (SELECT 1 FROM "Refund" any_refund WHERE any_refund."orderId" = tax_order."id") THEN 0
      END AS tax,
      tax_back.*
    FROM "Order" tax_order
    CROSS JOIN LATERAL (
      SELECT COUNT(*) AS refund_rows, COALESCE(SUM(part."quantity"), 0) AS refund_units, COALESCE(SUM(part."subtotal"), 0) AS refund_value,
        COALESCE(SUM(part.inside), 0) AS refund_tax, COUNT(*) - COUNT(part."subtotal" - part.inside) AS unread_rows
      FROM (
        SELECT tax_refund."quantity", tax_refund."subtotal",
          CASE WHEN tax_order."taxesIncluded" IS NOT TRUE THEN 0 WHEN tax_refund."tax" BETWEEN 0 AND tax_refund."subtotal" THEN tax_refund."tax" END AS inside
        FROM "RefundLineItem" tax_refund WHERE tax_refund."orderLineItemId" = ${line}."id"
      ) part
    ) tax_back
    WHERE tax_order."id" = ${line}."orderId"
    OFFSET 0
  ) tax_step)`;

/**
 * The line after discounts for a store: the rule with the switch on, `before` with it off, and without the tax in its price when
 * the store counts sales without tax. `line` must be in scope as an alias of "OrderLineItem".
 */
export const lineValueSql = (input: { storeId: string; line: Prisma.Sql; currencyCode: Prisma.Sql; before: Prisma.Sql }) =>
  Prisma.sql`CASE WHEN ${salesWithoutTaxSql(Prisma.sql`${input.storeId}::uuid`)} THEN ${lineNetWithoutTaxSql(input.line, input.currencyCode)}
    WHEN ${orderDiscountNetSql(Prisma.sql`${input.storeId}::uuid`)} THEN ${lineNetTotalSql(input.line, input.currencyCode)} ELSE ${input.before} END`;

/** The tax inside one refund row: 0 while the store counts sales with tax or when tax comes on top, NULL when it is there and cannot be read. */
const refundTaxSql = (storeId: string, row: Prisma.Sql) => Prisma.sql`CASE
    WHEN NOT ${salesWithoutTaxSql(Prisma.sql`${storeId}::uuid`)} THEN 0
    ELSE (SELECT CASE WHEN refund_tax_order."taxesIncluded" IS NOT TRUE THEN 0 WHEN ${row}."tax" BETWEEN 0 AND ${row}."subtotal" THEN ${row}."tax" END
      FROM "Refund" refund_tax_refund INNER JOIN "Order" refund_tax_order ON refund_tax_order."id" = refund_tax_refund."orderId"
      WHERE refund_tax_refund."id" = ${row}."refundId") END`;

/** What a refund aggregate must select for `lineRefundSql`, beside its own units and value. `row` is an alias of "RefundLineItem". */
export const refundReadabilitySql = (storeId: string, row: Prisma.Sql) =>
  Prisma.sql`COUNT(*) AS refund_rows, COUNT(*) - COUNT(${row}."subtotal" - (${refundTaxSql(storeId, row)})) AS refund_unread_rows, COALESCE(SUM(${refundTaxSql(storeId, row)}), 0) AS refund_tax`;

/** All the columns below come from one line and its (LEFT JOINed) refund aggregate. */
interface LineRefundColumns {
  /** The line's value from `lineValueSql`. */
  value: Prisma.Sql;
  quantity: Prisma.Sql;
  currentQuantity: Prisma.Sql;
  refundedUnits: Prisma.Sql;
  refundedValue: Prisma.Sql;
  /** Alias of the refund aggregate, for the columns of `refundReadabilitySql`. */
  refunds: Prisma.Sql;
}

/** `lineRefund` plus the share of units removed without a refund, as `lineSales` works it out. Holds the same ASSUMPTION; see there. */
const lineRefundRule = (c: LineRefundColumns) => {
  const value = Prisma.sql`${c.value}`;
  const refunded = Prisma.sql`(COALESCE(${c.refundedValue}, 0) - COALESCE(${c.refunds}.refund_tax, 0))`;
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
