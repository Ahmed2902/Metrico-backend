/**
 * Exact matching of a courier shipment to a Shopify order (SHP-02, SHP-03, SHP-04). Pure: no database.
 *
 * The only identifier is the merchant reference the courier echoes back. It matches an order when it is
 * exactly the order's name (`#1042`), the name without its `#`, or the numeric Shopify order id, after trimming
 * whitespace and at most one leading `#`. Bosta's Shopify app writes the shop's own `myshopify.com` handle in
 * front (`my-shop:#1042`); that prefix is removed only when it is exactly this store's handle, so a parcel of
 * another shop on the same Bosta account never matches here. There is no fuzzy matching and nothing is ever matched on a name,
 * phone, amount or area. A match is automatic only when exactly one order and exactly one live shipment carry
 * the reference; anything else stays unmatched for a person to link (SHP-04).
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

export type MatchDecision =
  | { outcome: 'LINK'; orderId: string; field: 'name' | 'shopifyOrderId' }
  | { outcome: 'NO_REFERENCE' }
  | { outcome: 'NO_ORDER' }
  | { outcome: 'AMBIGUOUS_ORDER' }
  | { outcome: 'AMBIGUOUS_SHIPMENT' };

export function decideMatch(input: {
  reference: string | null;
  orders: Array<{ id: string; field: 'name' | 'shopifyOrderId' }>;
  /** Other live (not replaced) shipments of the same store carrying the same reference. */
  otherShipmentsWithReference: number;
}): MatchDecision {
  if (!input.reference) return { outcome: 'NO_REFERENCE' };
  const distinct = [...new Map(input.orders.map((o) => [o.id, o])).values()];
  if (distinct.length === 0) return { outcome: 'NO_ORDER' };
  if (distinct.length > 1) return { outcome: 'AMBIGUOUS_ORDER' };
  if (input.otherShipmentsWithReference > 0) return { outcome: 'AMBIGUOUS_SHIPMENT' };
  return { outcome: 'LINK', orderId: distinct[0]!.id, field: distinct[0]!.field };
}
