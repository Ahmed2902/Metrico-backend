/**
 * Opt-in customer identity for orders (AHM-187). Kept apart from the standard order queries on purpose: the App Store
 * readiness gate keeps customer fields out of `shopify-order.queries.ts`. Only the customer's id is ever requested,
 * never a name, email, phone or address, and only when SHOPIFY_ORDER_CUSTOMER_SYNC is on. Shopify gates the customer
 * object behind the `read_customers` scope and protected customer data approval.
 */
export const ORDER_CUSTOMER_FIELDS = 'customer { id }';

/** Adds the customer id field to an order query, right after `sourceName`. A no-op when it is already there. */
export function withOrderCustomerFields(query: string): string {
  if (/\n\s*customer\s*\{\s*id\s*\}/.test(query)) return query;
  return query.replace(/(\n\s*)sourceName\n/, `$1sourceName$1${ORDER_CUSTOMER_FIELDS}\n`);
}

/** The same query without the customer field, for a shop where Shopify denies it. */
export function withoutOrderCustomerFields(query: string): string {
  return query.replace(/\s*customer\s*\{\s*id\s*\}/g, '');
}
