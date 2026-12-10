/**
 * Opt-in region capture for orders (AHM-192). Kept apart from the standard order queries on purpose:
 * the App Store readiness gate forbids address fields in `shopify-order.queries.ts`, and these are
 * only requested when SHOPIFY_ORDER_REGION_SYNC is on, which needs Shopify's approval for protected
 * customer data (level 2). Only the four region subfields are ever requested: no street, name or contact detail.
 */
export const ORDER_REGION_FIELDS = 'shippingAddress { countryCode province provinceCode city }';

/** Adds the region fields to an order query, right after `sourceName`. A no-op when they are already there. */
export function withOrderRegionFields(query: string): string {
  if (query.includes('shippingAddress')) return query;
  return query.replace(/(\n\s*)sourceName\n/, `$1sourceName$1${ORDER_REGION_FIELDS}\n`);
}

/** The same query without the region fields, for a shop where Shopify denies the address. */
export function withoutOrderRegionFields(query: string): string {
  return query.replace(/\s*shippingAddress\s*\{[^}]*\}/g, '');
}
