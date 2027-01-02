/**
 * Exact matching of a courier shipment to a Shopify order (SHP-02, SHP-03, SHP-04). Pure: no database.
 *
 * Two identifiers, each compared exactly: the merchant reference the courier echoes back, and the tracking number Shopify holds on the
 * order's fulfilment (approved by the owner, 2027-01-02). When they point to different orders, nothing is linked.
 *
 * The reference matches an order when it is
 * exactly the order's name (`#1042`), the name without its `#`, or the numeric Shopify order id, after trimming
 * whitespace and at most one leading `#`. Bosta's Shopify app writes the shop's own `myshopify.com` handle in
 * front (`my-shop:#1042`); that prefix is removed only when it is exactly this store's handle, so a parcel of
 * another shop on the same Bosta account never matches here. Nothing is ever linked on a name,
 * phone, amount or area: an order that only looks right is a suggestion a person confirms (`shipment-suggestion.ts`). A match is
 * automatic only when exactly one order and exactly one live shipment carry the identifier; anything else stays unmatched (SHP-04).
 *
 * A parcel made before its order was placed is another order's parcel: order names repeat when a shop starts again or a second shop
 * uses the same courier account, so such an order is never linked.
 *
 * The prefixed form is third-party evidence (two unrelated integrations store it); parcels made by hand in the
 * Bosta dashboard can have no reference at all, seen on a real account (AHM-204).
 */
export function normalizeReference(value: string | null | undefined, shopHandle: string | null = null): string | null {
  if (typeof value !== 'string') return null;
  let text = value.trim();
  const prefix = shopHandle ? shopPrefixes(shopHandle).find((p) => text.startsWith(p)) : undefined;
  if (prefix) text = text.slice(prefix.length).trim();
  const trimmed = text.replace(/^#/, '').trim();
  return trimmed.length > 0 && trimmed.length <= 300 ? trimmed : null;
}

/** `my-shop` for `my-shop.myshopify.com`. */
export function shopHandleOf(myshopifyDomain: string | null | undefined): string | null {
  return myshopifyDomain?.trim().toLowerCase().replace(/\.myshopify\.com$/, '') || null;
}

function shopPrefixes(shopHandle: string): string[] {
  return [`${shopHandle}:`, `${shopHandle}.myshopify.com:`];
}

/** Every form a shipment of this shop can store for one reference, to find parcels that share it. */
export function shipmentReferenceForms(reference: string, shopHandle: string | null): string[] {
  const names = [reference, `#${reference}`];
  return [...names, ...(shopHandle ? shopPrefixes(shopHandle) : []).flatMap((p) => names.map((n) => p + n))];
}

/** Every stored form an order can show for this reference. */
export function orderLookupForms(reference: string): { names: string[]; shopifyOrderId: string | null } {
  return {
    names: [reference, `#${reference}`],
    shopifyOrderId: /^\d{1,20}$/.test(reference) ? `gid://shopify/Order/${reference}` : null,
  };
}

export type MatchField = 'name' | 'shopifyOrderId' | 'trackingNumber';
export type MatchOrder = { id: string; placedAt: Date };

export type MatchDecision =
  | { outcome: 'LINK'; orderId: string; field: MatchField }
  | { outcome: 'NO_REFERENCE' }
  | { outcome: 'NO_ORDER' }
  | { outcome: 'AMBIGUOUS_ORDER' }
  | { outcome: 'AMBIGUOUS_SHIPMENT' }
  /** The order number points to one order and the tracking number to another. */
  | { outcome: 'CONFLICT' }
  /** The only order that fits was placed after the parcel was made. */
  | { outcome: 'PARCEL_OLDER_THAN_ORDER' }
  /** A person said this parcel is not that order's. */
  | { outcome: 'REJECTED' };

/** Two clocks and a time zone written wrong are at most this far apart. */
const CLOCK_SLACK_MS = 2 * 86_400_000;

export function madeBeforeOrder(parcelAt: Date | null, placedAt: Date): boolean {
  return parcelAt !== null && parcelAt.getTime() < placedAt.getTime() - CLOCK_SLACK_MS;
}

export function decideMatch(input: {
  reference: string | null;
  orders: Array<MatchOrder & { field: 'name' | 'shopifyOrderId' }>;
  /** Other live (not replaced) shipments of the same store carrying the same reference. */
  otherShipmentsWithReference: number;
  /** Orders whose fulfilment holds the parcel's tracking number, and other live shipments with that number. */
  tracking?: { orders: MatchOrder[]; otherShipments: number };
  /** When the parcel was made, or the earliest time known for it. Null: not known. */
  parcelAt?: Date | null;
  refusedOrderIds?: ReadonlySet<string>;
}): MatchDecision {
  const possible = <T extends MatchOrder>(orders: readonly T[]) => [...new Map(orders.map((o) => [o.id, o])).values()].filter((o) => !madeBeforeOrder(input.parcelAt ?? null, o.placedAt));
  const named = input.reference ? input.orders : [];
  const tracked = input.tracking?.orders ?? [];
  const byReference = possible(named);
  const byTracking = possible(tracked);

  const link = (orderId: string, field: MatchField): MatchDecision => (input.refusedOrderIds?.has(orderId) ? { outcome: 'REJECTED' } : { outcome: 'LINK', orderId, field });

  if (byTracking.length > 0) {
    const shared = byReference.filter((o) => byTracking.some((t) => t.id === o.id));
    if (byReference.length > 0 && shared.length === 0) return { outcome: 'CONFLICT' };
    // The number is on one order, or on several of which the order number names one.
    const only = byTracking.length === 1 ? byTracking[0]! : shared.length === 1 ? shared[0]! : null;
    if (!only) return { outcome: 'AMBIGUOUS_ORDER' };
    if (input.tracking!.otherShipments > 0) return { outcome: 'AMBIGUOUS_SHIPMENT' };
    return link(only.id, 'trackingNumber');
  }

  if (named.length + tracked.length > 0 && byReference.length === 0) return { outcome: 'PARCEL_OLDER_THAN_ORDER' };
  if (!input.reference) return { outcome: 'NO_REFERENCE' };
  if (byReference.length === 0) return { outcome: 'NO_ORDER' };
  if (byReference.length > 1) return { outcome: 'AMBIGUOUS_ORDER' };
  if (input.otherShipmentsWithReference > 0) return { outcome: 'AMBIGUOUS_SHIPMENT' };
  return link(byReference[0]!.id, byReference[0]!.field);
}
