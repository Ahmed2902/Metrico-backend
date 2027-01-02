import { AppError } from '../../../errors/app-error.js';
import { logger } from '../../../lib/logger.js';
import { withoutOrderCustomerFields } from './shopify-order.customer-fields.js';
import { withoutOrderPaymentGateways } from './shopify-order.payment-fields.js';
import { withoutOrderRegionFields } from './shopify-order.region-fields.js';
import { ORDER_TAX_FIELDS, withoutOrderTaxFields, withoutSelection } from './shopify-order.tax-fields.js';
import { withoutOrderTracking } from './shopify-order.tracking-fields.js';

const withoutPurchasingEntity = (query: string) => query.replace(/\s*purchasingEntity\s*\{\s*__typename\s*\}/g, '');
export const withoutOrderVisits = (query: string) => query.replace(/\s*(?:firstVisit|lastVisit)\s*\{[^}]+\{[^}]+\}\s*\}/g, '');

/** The parts an order still imports without, and how to take each one out of a query. */
const OPTIONAL_PARTS: Array<{ fields: string; without: (query: string) => string }> = [
  { fields: 'paymentGatewayNames', without: withoutOrderPaymentGateways },
  { fields: 'customer', without: withoutOrderCustomerFields },
  { fields: 'shippingAddress', without: withoutOrderRegionFields },
  { fields: 'fulfillments|trackingInfo', without: withoutOrderTracking },
  { fields: 'purchasingEntity', without: withoutPurchasingEntity },
  { fields: 'firstVisit|lastVisit', without: withoutOrderVisits },
  ...ORDER_TAX_FIELDS.map((field) => ({ fields: field, without: (query: string) => withoutSelection(query, field) })),
];

/** Shopify's limit for one query. Tracking numbers go first (the daily read has them too), then the tax: an order must still import. */
const TOO_EXPENSIVE = /exceeds the single query max cost limit/i;

/** The query without every optional field Shopify's message says is denied or unknown. The same query when it names none. */
export function queryWithoutDeniedFields(query: string, message: string): string {
  if (TOO_EXPENSIVE.test(message)) {
    const withoutTracking = withoutOrderTracking(query);
    if (withoutTracking !== query) return withoutTracking;
    const smaller = withoutOrderTaxFields(query);
    // Said out loud: these orders are stored with their tax as "not read".
    if (smaller !== query) logger.warn('Shopify finds the order query too expensive; reading orders without their tax');
    return smaller;
  }
  return OPTIONAL_PARTS.reduce(
    (current, part) => (new RegExp(`Access denied for (?:${part.fields}) field|Field '(?:${part.fields})' doesn't exist`, 'i').test(message) ? part.without(current) : current),
    query,
  );
}

/**
 * Runs an order query, taking out what Shopify rejects and trying again until it is accepted or nothing more can be
 * removed. Shopify may reject one part at a time, so there is one retry per optional part. Returns the accepted query
 * too, so the next page does not ask for the denied fields again.
 */
export async function runWithoutDeniedFields<T>(
  query: string,
  run: (query: string) => Promise<T>,
  next: (query: string, error: AppError) => string = (current, error) => queryWithoutDeniedFields(current, error.message),
): Promise<{ data: T; query: string }> {
  let current = query;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { data: await run(current), query: current };
    } catch (error) {
      const fallback = error instanceof AppError ? next(current, error) : current;
      if (attempt >= OPTIONAL_PARTS.length || fallback === current) throw error;
      current = fallback;
    }
  }
}
