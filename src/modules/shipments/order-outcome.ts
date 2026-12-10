import type { ShipmentKind, ShipmentStatus } from '../../generated/prisma/client.js';

/**
 * What the courier says happened to an order, derived from all of its shipments (SHP-06, SHP-07, SHP-10).
 * Pure: no database. The order is the unit; one delivered shipment out of two is not a delivered order.
 *
 *  - NO_SHIPMENT: nothing linked yet.
 *  - IN_PROGRESS: a shipment is still moving and none has failed, been returned or been cancelled.
 *  - DELIVERED: every live delivery shipment is delivered.
 *  - PARTIALLY_DELIVERED: some are delivered and the rest are not (yet) or never will be.
 *  - RETURNED: nothing was delivered and the parcel came back to the merchant.
 *  - FAILED: nothing was delivered and a shipment is in an exception (lost, damaged, on hold, failed attempt).
 *  - CANCELLED: every shipment was cancelled.
 *  - UNKNOWN: a shipment the lifecycle cannot read decides the answer. Never read as delivered.
 *
 * A shipment replaced by a successor (SHP-08) is ignored. Return pickups from the customer do not change the
 * delivery outcome; they are reported separately in `customerReturn` and handled by the revenue rules (AHM-210).
 */
export type OrderOutcome =
  | 'NO_SHIPMENT'
  | 'IN_PROGRESS'
  | 'DELIVERED'
  | 'PARTIALLY_DELIVERED'
  | 'RETURNED'
  | 'FAILED'
  | 'CANCELLED'
  | 'UNKNOWN';

export type CustomerReturn = 'NONE' | 'IN_PROGRESS' | 'COMPLETED';

export interface OutcomeShipment {
  kind: ShipmentKind;
  status: ShipmentStatus;
  successorShipmentId?: string | null;
}

const MOVING: ShipmentStatus[] = ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'RETURN_IN_PROGRESS'];
const OUTBOUND: ShipmentKind[] = ['FORWARD', 'EXCHANGE', 'UNKNOWN'];

export function deriveOrderOutcome(all: OutcomeShipment[]): { outcome: OrderOutcome; customerReturn: CustomerReturn } {
  const live = all.filter((s) => !s.successorShipmentId);
  const customerReturns = live.filter((s) => s.kind === 'CUSTOMER_RETURN');
  const customerReturn: CustomerReturn =
    customerReturns.length === 0
      ? 'NONE'
      : customerReturns.some((s) => s.status === 'RETURNED')
        ? 'COMPLETED'
        : customerReturns.some((s) => MOVING.includes(s.status))
          ? 'IN_PROGRESS'
          : 'NONE';

  // A return-to-sender shipment is the way back of a delivery that failed, so it counts as "came back".
  const outbound = live.filter((s) => OUTBOUND.includes(s.kind));
  const rts = live.filter((s) => s.kind === 'RETURN_TO_SENDER');
  const considered = [...outbound, ...rts];
  if (considered.length === 0) return { outcome: customerReturns.length ? 'UNKNOWN' : 'NO_SHIPMENT', customerReturn };

  const delivered = outbound.filter((s) => s.status === 'DELIVERED').length;
  const unknown = considered.filter((s) => s.status === 'UNKNOWN' || (s.kind === 'UNKNOWN' && s.status !== 'DELIVERED')).length;
  const moving = considered.some((s) => MOVING.includes(s.status));
  const returned = considered.some((s) => s.status === 'RETURNED');
  const failed = considered.some((s) => s.status === 'EXCEPTION' || s.status === 'DELIVERY_FAILED');
  const allCancelled = considered.every((s) => s.status === 'CANCELLED');

  let outcome: OrderOutcome;
  if (allCancelled) outcome = 'CANCELLED';
  else if (delivered > 0 && delivered === outbound.length && !moving && unknown === 0) outcome = 'DELIVERED';
  else if (delivered > 0) outcome = outbound.length > 1 || unknown > 0 || moving ? 'PARTIALLY_DELIVERED' : 'DELIVERED';
  else if (unknown > 0) outcome = 'UNKNOWN';
  else if (moving) outcome = 'IN_PROGRESS';
  else if (returned) outcome = 'RETURNED';
  else if (failed) outcome = 'FAILED';
  else outcome = 'CANCELLED';
  return { outcome, customerReturn };
}
