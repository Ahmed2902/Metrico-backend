/**
 * The tax Shopify reports on an order (docs/SALES_WITHOUT_TAX.md): what may be left out of a query, and the tax of the
 * shipping that is still charged. Every one of these fields is optional: an order imports without them and stays "not read".
 */
import { Prisma } from '../../../generated/prisma/client.js';
import type { ShopifyRefund, ShopifyShippingLine } from './shopify-order.schema.js';

/** The query without a field and everything asked for inside it, wherever it is asked for. */
export function withoutSelection(query: string, field: string): string {
  const start = new RegExp(`\\s*\\b${field}\\b(?:\\([^)]*\\))?(\\s*\\{)?`).exec(query);
  if (!start) return query;
  let end = start.index + start[0].length;
  for (let depth = start[1] ? 1 : 0; depth > 0 && end < query.length; end += 1) {
    if (query[end] === '{') depth += 1;
    if (query[end] === '}') depth -= 1;
  }
  return withoutSelection(query.slice(0, start.index) + query.slice(end), field);
}

const LINE_VALUE_BEFORE_TAX = 'priceAfterAllDiscountsBeforeTaxesSet';
/** The API version from which Shopify knows `priceAfterAllDiscountsBeforeTaxesSet`. */
const LINE_VALUE_BEFORE_TAX_SINCE = '2026-07';

export const ORDER_TAX_FIELDS = [LINE_VALUE_BEFORE_TAX, 'taxesIncluded', 'refundShippingLines', 'shippingLines', 'taxLines'] as const;

export const withoutOrderTaxFields = (query: string) => ORDER_TAX_FIELDS.reduce<string>(withoutSelection, query);

/** An older connection is not asked for a field it does not have. */
export const forApiVersion = (query: string, apiVersion: string) =>
  apiVersion >= LINE_VALUE_BEFORE_TAX_SINCE ? query : withoutSelection(query, LINE_VALUE_BEFORE_TAX);

/** The same text rule as for discounts: a plain decimal string in the shop currency, or it is not read. */
const PLAIN_AMOUNT = /^[0-9]{1,14}([.][0-9]{1,6})?$/;
const readAmount = (money: { amount: string; currencyCode: string } | undefined, currencyCode: string) =>
  money && money.currencyCode === currencyCode && PLAIN_AMOUNT.test(money.amount) ? new Prisma.Decimal(money.amount) : null;

type RefundedShipping = ShopifyRefund['refundShippingLines'];

/**
 * The tax inside (or on top of) the shipping that is still charged: the tax lines of every shipping line that is not removed,
 * less the tax of the shipping that was refunded. Null, never 0, when any part of it cannot be read or does not fit.
 */
export function currentShippingTax(input: {
  currencyCode: string;
  taxesIncluded: boolean | null | undefined;
  /** Shopify's current shipping, after refunds and discounts. */
  shipping: { amount: string; currencyCode: string };
  lines: readonly ShopifyShippingLine[] | null;
  /** One entry per refund of the order. Undefined where Shopify did not send its shipping. */
  refunds: readonly RefundedShipping[];
}): string | null {
  const shipping = readAmount(input.shipping, input.currencyCode);
  if (!input.lines || shipping === null || (input.lines.length === 0 && shipping.gt(0))) return null;

  const lines = input.lines.map((line) => ({ id: line.id ?? null, isRemoved: line.isRemoved, tax: line.isRemoved ? null : sumTaxLines(line.taxLines, input.currencyCode) }));
  if (lines.some((line) => !line.isRemoved && line.tax === null)) return null;
  for (const refund of input.refunds) {
    if (!refund || refund.pageInfo.hasNextPage) return null;
    for (const refunded of refund.nodes) {
      const tax = readAmount(refunded.taxAmountSet?.shopMoney, input.currencyCode);
      if (tax === null) return null;
      const line = lines.find((item) => item.id !== null && item.id === refunded.shippingLine?.id);
      // Which line it came off is not known, and with tax on it that decides the answer.
      if (!line && tax.gt(0)) return null;
      // The tax of a removed line is not counted above, so its refund has nothing to come off.
      if (line?.tax) line.tax = line.tax.minus(tax);
    }
  }
  if (lines.some((line) => line.tax?.isNegative())) return null;
  const total = lines.reduce((sum, line) => sum.plus(line.tax ?? 0), new Prisma.Decimal(0));
  // Tax inside the price can never be more than the price. Tax on top is not limited by it.
  return input.taxesIncluded !== false && total.gt(shipping) ? null : total.toString();
}

/** The shipping one refund gave back. Null, never 0, when Shopify did not send it or a part cannot be read. */
export function refundedShippingOf(refunded: RefundedShipping, currencyCode: string): { subtotal: string; tax: string } | null {
  if (!refunded || refunded.pageInfo.hasNextPage) return null;
  let [subtotal, tax] = [new Prisma.Decimal(0), new Prisma.Decimal(0)];
  for (const line of refunded.nodes) {
    const amounts = [readAmount(line.subtotalAmountSet?.shopMoney, currencyCode), readAmount(line.taxAmountSet?.shopMoney, currencyCode)] as const;
    if (amounts[0] === null || amounts[1] === null) return null;
    [subtotal, tax] = [subtotal.plus(amounts[0]), tax.plus(amounts[1])];
  }
  return { subtotal: subtotal.toString(), tax: tax.toString() };
}

function sumTaxLines(taxLines: ShopifyShippingLine['taxLines'], currencyCode: string): Prisma.Decimal | null {
  if (!taxLines) return null;
  let sum = new Prisma.Decimal(0);
  for (const taxLine of taxLines) {
    const amount = readAmount(taxLine.priceSet.shopMoney, currencyCode);
    if (amount === null) return null;
    sum = sum.plus(amount);
  }
  return sum;
}
