/**
 * Courier data-quality checks (AHM-212, 08.10). Pure: rows and a clock go in, Data quality items come out.
 *
 * Drift between Shopify and the courier is caught from what is stored, so each check says what it saw, how many, and links
 * to the order or the shipment so the merchant can act on it (link it, ask the courier, fix the fee). Nothing here talks to
 * the courier. A check that cannot be answered from stored data does not run: it never reports a guess.
 *
 *   FULFILLED_ORDER_NO_SHIPMENT   a fulfilled order older than N days with no live shipment (orders from after the courier was connected)
 *   SHIPMENT_NO_ORDER             a shipment with no linked order for more than N days (cash collections have none by design)
 *   SHIPMENT_STUCK                a shipment in the same open status for longer than that status allows
 *   SHIPMENT_FEE_MISSING          a finished shipment for which the courier reported no delivery fee
 *   COD_AMOUNT_MISMATCH           the cash the courier collects differs from the order total
 */
export const COURIER_HEALTH_THRESHOLDS = {
  /** A fulfilled order should have a shipment within this many days. */
  noShipmentDays: 3,
  /** An unlinked shipment older than this has been waiting for a match too long. */
  unlinkedDays: 2,
  /** Longest an open status may last before the shipment counts as stuck, in days. */
  stuckDays: { CREATED: 3, IN_TRANSIT: 7, OUT_FOR_DELIVERY: 2, RETURN_IN_PROGRESS: 10, EXCEPTION: 3 } as Record<string, number>,
  /** COD may differ from the order total by this much (absolute or relative) before it is flagged. */
  codToleranceAbsolute: 1,
  codToleranceRelative: 0.01,
  /** Rows listed in an item. The count always covers all of them. */
  maxListed: 10,
} as const;

export type CourierHealthCode = 'FULFILLED_ORDER_NO_SHIPMENT' | 'SHIPMENT_NO_ORDER' | 'SHIPMENT_STUCK' | 'SHIPMENT_FEE_MISSING' | 'COD_AMOUNT_MISMATCH';
export type CourierHealthSeverity = 'INFO' | 'WARNING';

export interface HealthLink {
  type: 'ORDER' | 'SHIPMENT';
  id: string;
  label: string;
  detail: string;
}
export interface CourierHealthItem {
  code: CourierHealthCode;
  severity: CourierHealthSeverity;
  title: string;
  message: string;
  /** All rows the check found, and the first ones listed with links. */
  count: number;
  links: HealthLink[];
  truncated: boolean;
}

export interface OrderFact {
  id: string;
  name: string;
  createdAt: Date;
  totalAmount: number | null;
  currencyCode: string;
}
export interface ShipmentFact {
  id: string;
  trackingNumber: string | null;
  kind: string;
  status: string;
  /** When the courier says the status started; falls back to when we last saw the shipment. */
  statusSince: Date;
  createdAt: Date;
  shippingFee: number | null;
  codAmount: number | null;
  currencyCode: string | null;
  linkedOrderId: string | null;
  linkedOrderName: string | null;
  linkedOrderTotal: number | null;
  linkedOrderCurrency: string | null;
}

const DAY = 86_400_000;
const days = (from: Date, to: Date) => Math.floor((to.getTime() - from.getTime()) / DAY);
const FINISHED = new Set(['DELIVERED', 'DELIVERY_FAILED', 'RETURNED']);
const DELIVERY_KINDS = new Set(['FORWARD', 'EXCHANGE']);
const FEE_KINDS = new Set(['FORWARD', 'EXCHANGE', 'CUSTOMER_RETURN', 'RETURN_TO_SENDER']);
const money = (value: number, currency: string) => `${Math.round(value * 100) / 100} ${currency}`;

function item(code: CourierHealthCode, severity: CourierHealthSeverity, title: string, message: string, links: HealthLink[]): CourierHealthItem | null {
  if (links.length === 0) return null;
  const max = COURIER_HEALTH_THRESHOLDS.maxListed;
  return { code, severity, title, message, count: links.length, links: links.slice(0, max), truncated: links.length > max };
}

/** Fulfilled orders with no live shipment. The caller passes orders that are fulfilled, not cancelled or test, and newer than the courier connection. */
export function fulfilledWithoutShipment(orders: readonly OrderFact[], now: Date): CourierHealthItem | null {
  const due = orders.filter((o) => days(o.createdAt, now) >= COURIER_HEALTH_THRESHOLDS.noShipmentDays);
  return item(
    'FULFILLED_ORDER_NO_SHIPMENT',
    'WARNING',
    'Fulfilled orders with no courier shipment',
    `These orders are fulfilled in Shopify but have no courier shipment linked after ${COURIER_HEALTH_THRESHOLDS.noShipmentDays} days. They count as assumed, not courier-confirmed, until a shipment is linked.`,
    due.map((o) => ({ type: 'ORDER' as const, id: o.id, label: o.name, detail: `Placed ${days(o.createdAt, now)} days ago` })),
  );
}

/** Shipments with no linked order for too long. Cash collections never have one, and a replaced shipment is not waiting. */
export function shipmentsWithoutOrder(shipments: readonly ShipmentFact[], now: Date): CourierHealthItem | null {
  const due = shipments.filter((s) => s.linkedOrderId === null && s.kind !== 'CASH_COLLECTION' && s.status !== 'CANCELLED' && days(s.createdAt, now) >= COURIER_HEALTH_THRESHOLDS.unlinkedDays);
  return item(
    'SHIPMENT_NO_ORDER',
    'WARNING',
    'Courier shipments with no order',
    `These shipments were not matched to a Shopify order after ${COURIER_HEALTH_THRESHOLDS.unlinkedDays} days, so their outcome and fees cannot count toward any order. Confirm the order Metrico suggests, or link them by hand.`,
    due.map((s) => ({ type: 'SHIPMENT' as const, id: s.id, label: s.trackingNumber ?? s.id, detail: `Seen ${days(s.createdAt, now)} days ago` })),
  );
}

/** Shipments in one open status for longer than that status allows. */
export function stuckShipments(shipments: readonly ShipmentFact[], now: Date): CourierHealthItem | null {
  const stuck = shipments
    .map((s) => ({ s, limit: COURIER_HEALTH_THRESHOLDS.stuckDays[s.status] }))
    .filter(({ s, limit }) => limit !== undefined && days(s.statusSince, now) > limit);
  return item(
    'SHIPMENT_STUCK',
    'WARNING',
    'Shipments stuck in a status',
    'These shipments have not changed status for longer than usual. The courier may need a nudge, or its updates may not be reaching Metrico.',
    stuck.map(({ s }) => ({ type: 'SHIPMENT' as const, id: s.id, label: s.trackingNumber ?? s.id, detail: `${s.status} for ${days(s.statusSince, now)} days` })),
  );
}

/** Finished shipments for which the courier reported no fee. INFO: the cost is Unknown, not wrong. */
export function shipmentsMissingFee(shipments: readonly ShipmentFact[]): CourierHealthItem | null {
  const missing = shipments.filter((s) => FINISHED.has(s.status) && FEE_KINDS.has(s.kind) && s.shippingFee === null);
  return item(
    'SHIPMENT_FEE_MISSING',
    'INFO',
    'Courier fee not reported',
    'The courier has not reported a fee for these finished shipments, so the shipping cost of their orders is Unknown, not zero.',
    missing.map((s) => ({ type: 'SHIPMENT' as const, id: s.id, label: s.trackingNumber ?? s.id, detail: `${s.status}, no fee` })),
  );
}

/** Cash on delivery that differs from the order total. Only delivery legs with the same known currency are compared. */
export function codMismatches(shipments: readonly ShipmentFact[]): CourierHealthItem | null {
  const t = COURIER_HEALTH_THRESHOLDS;
  const out: HealthLink[] = [];
  for (const s of shipments) {
    if (!DELIVERY_KINDS.has(s.kind) || s.status === 'CANCELLED') continue;
    if (s.codAmount === null || s.linkedOrderTotal === null || !s.linkedOrderId) continue;
    // A courier amount whose currency was never recorded is not compared against the order, and nor is one in another currency.
    if (s.currencyCode === null || s.currencyCode !== s.linkedOrderCurrency) continue;
    const gap = Math.abs(s.codAmount - s.linkedOrderTotal);
    if (gap <= Math.max(t.codToleranceAbsolute, Math.abs(s.linkedOrderTotal) * t.codToleranceRelative)) continue;
    out.push({
      type: 'SHIPMENT',
      id: s.id,
      label: s.trackingNumber ?? s.id,
      detail: `Courier collects ${money(s.codAmount, s.currencyCode)}, order ${s.linkedOrderName ?? ''} is ${money(s.linkedOrderTotal, s.currencyCode)}`.replace('  ', ' '),
    });
  }
  return item('COD_AMOUNT_MISMATCH', 'WARNING', 'Cash to collect differs from the order total', 'The cash the courier will collect is not the order total (beyond a small tolerance). Check for a changed order, a discount or a wrong amount on the shipment.', out);
}

export interface CourierHealthInput {
  now: Date;
  orders: readonly OrderFact[];
  shipments: readonly ShipmentFact[];
}

export function courierHealthItems(input: CourierHealthInput): CourierHealthItem[] {
  return [
    fulfilledWithoutShipment(input.orders, input.now),
    shipmentsWithoutOrder(input.shipments, input.now),
    stuckShipments(input.shipments, input.now),
    shipmentsMissingFee(input.shipments),
    codMismatches(input.shipments),
  ].filter((i): i is CourierHealthItem => i !== null);
}
