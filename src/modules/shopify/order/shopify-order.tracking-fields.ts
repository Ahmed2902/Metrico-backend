import { trackingKey } from '../../../lib/tracking-key.js';
import { withoutSelection } from './shopify-order.tax-fields.js';
import type { ShopifyFulfillment } from './shopify-order.schema.js';

/** The query without the tracking numbers: an order imports without them, and its parcels then match by order number only. */
export const withoutOrderTracking = (query: string): string => withoutSelection(query, 'fulfillments');

/** A cancelled or failed fulfilment says nothing about the parcel that was sent. */
const DEAD = new Set(['CANCELLED', 'ERROR', 'FAILURE']);

/** Every tracking number of the order, in the form parcels are compared in. */
export function orderTrackingNumbers(fulfillments: readonly ShopifyFulfillment[]): string[] {
  const live = fulfillments.filter((f) => !DEAD.has((f.status ?? '').toUpperCase()));
  return [...new Set(live.flatMap((f) => f.trackingInfo.map((info) => trackingKey(info.number)).filter((key): key is string => key !== null)))].sort();
}
