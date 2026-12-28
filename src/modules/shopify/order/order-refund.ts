/**
 * Money given back on an order without naming a product: a goodwill amount, or what was agreed on the phone. Shopify takes it off the
 * store's sales, and so do we. No product gets a share of it (REV-09).
 *
 * A refund of shipping is not part of it: Shopify's current shipping, which we read, is already without it. Neither is money that
 * pays out goods returned earlier: their value already left sales when the lines came back (REV-11, never twice).
 * The SQL side is `orderRefundSql` below; both are held to the same cases by a test.
 */
import { Prisma } from '../../../generated/prisma/client.js';

type Decimal = Prisma.Decimal;
type Amount = { toString(): string } | null | undefined;
const decimal = (value: Amount): Decimal | null => (value === null || value === undefined ? null : new Prisma.Decimal(value.toString()));
const ZERO = new Prisma.Decimal(0);
/** A cent of rounding between the money of a refund and its shipping. */
const CENT = '0.01';

export interface OrderRefundInput {
  taxesIncluded: boolean | null;
  refunds: ReadonlyArray<{
    totalRefunded: Amount;
    /** Null: not read. */
    shippingSubtotal: Amount;
    shippingTax: Amount;
    lineItems: ReadonlyArray<{ subtotal: Amount; tax: Amount }>;
  }>;
}

/** What an amount is with its tax, where tax may come on top of it. Null when it cannot be read. */
function withTax(subtotal: Amount, tax: Amount, taxesIncluded: boolean | null): Decimal | null {
  const value = decimal(subtotal);
  const added = decimal(tax);
  if (value === null || taxesIncluded === true) return value;
  if (added === null) return null;
  return taxesIncluded === false || added.isZero() ? value.plus(added) : null;
}

export function orderRefund(order: OrderRefundInput): number | null {
  let loose = ZERO;
  let owed = ZERO;
  let unread = false;
  const loosely = order.refunds.filter((refund) => refund.lineItems.length === 0 && !decimal(refund.totalRefunded)?.isZero());
  if (loosely.length === 0) return 0;
  for (const refund of loosely) {
    const money = decimal(refund.totalRefunded);
    const shipping = withTax(refund.shippingSubtotal, refund.shippingTax, order.taxesIncluded);
    if (money === null || shipping === null || shipping.gt(money.plus(CENT))) unread = true;
    else loose = loose.plus(Prisma.Decimal.max(0, money.minus(shipping)));
  }
  for (const refund of order.refunds) {
    if (refund.lineItems.length === 0) continue;
    const money = decimal(refund.totalRefunded);
    const values = refund.lineItems.map((line) => withTax(line.subtotal, line.tax, order.taxesIncluded));
    if (money === null || values.some((value) => value === null)) unread = true;
    else owed = owed.plus(Prisma.Decimal.max(0, values.reduce<Decimal>((sum, value) => sum.plus(value!), ZERO).minus(money)));
  }
  return unread ? null : Prisma.Decimal.max(0, loose.minus(owed)).toNumber();
}

const withTaxSql = (subtotal: Prisma.Sql, tax: Prisma.Sql, taxesIncluded: Prisma.Sql) =>
  Prisma.sql`CASE WHEN ${taxesIncluded} THEN ${subtotal} WHEN ${taxesIncluded} = FALSE OR ${tax} = 0 THEN ${subtotal} + ${tax} END`;

/** `orderRefund` for one order: an alias of "Order" in scope. NULL when it cannot be read. */
export const orderRefundSql = (order: Prisma.Sql) => Prisma.sql`(
  SELECT CASE
    WHEN COUNT(*) FILTER (WHERE back.loose) = 0 THEN 0
    WHEN COUNT(*) FILTER (WHERE back.amount IS NULL) > 0 THEN NULL
    ELSE GREATEST(COALESCE(SUM(back.amount) FILTER (WHERE back.loose), 0) - COALESCE(SUM(back.amount) FILTER (WHERE NOT back.loose), 0), 0)
  END
  FROM (
    SELECT lines.rows = 0 AS loose, CASE
      WHEN lines.rows > 0 THEN CASE WHEN lines.read = lines.rows AND refund."totalRefunded" IS NOT NULL THEN GREATEST(lines.value - refund."totalRefunded", 0) END
      WHEN shipping.value <= refund."totalRefunded" + ${CENT}::numeric THEN GREATEST(refund."totalRefunded" - shipping.value, 0)
    END AS amount
    FROM "Refund" refund
    CROSS JOIN LATERAL (
      SELECT COUNT(*) AS rows, COUNT(part.value) AS read, SUM(part.value) AS value
      FROM (SELECT ${withTaxSql(Prisma.sql`line."subtotal"`, Prisma.sql`line."tax"`, Prisma.sql`${order}."taxesIncluded"`)} AS value FROM "RefundLineItem" line WHERE line."refundId" = refund."id") part
    ) lines
    CROSS JOIN LATERAL (SELECT ${withTaxSql(Prisma.sql`refund."shippingSubtotal"`, Prisma.sql`refund."shippingTax"`, Prisma.sql`${order}."taxesIncluded"`)} AS value) shipping
    WHERE refund."orderId" = ${order}."id" AND (lines.rows > 0 OR refund."totalRefunded" IS DISTINCT FROM 0)
  ) back)`;
