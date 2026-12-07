/**
 * Exact matching of a courier shipment to a Shopify order (SHP-02, SHP-03, SHP-04). Pure: no database.
 *
 * The only identifier is the merchant reference the courier echoes back. It matches an order when it is
 * exactly the order's name (`#1042`), the name without its `#`, or the numeric Shopify order id, after trimming
 * whitespace and at most one leading `#`. There is no fuzzy matching and nothing is ever matched on a name,
 * phone, amount or area. A match is automatic only when exactly one order and exactly one live shipment carry
 * the reference; anything else stays unmatched for a person to link (SHP-04).
 *
 * Which reference Bosta merchants actually send is Unconfirmed until a real account is used (AHM-204).
 */
export function normalizeReference(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^#/, '').trim();
  return trimmed.length > 0 && trimmed.length <= 300 ? trimmed : null;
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
