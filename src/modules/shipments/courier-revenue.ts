import type { ShipmentKind, ShipmentStatus } from '../../generated/prisma/client.js';
import { deriveOrderOutcome } from './order-outcome.js';

/**
 * What the courier lets us say about an order's revenue (REV-01, REV-05, SHP-11..13, AHM-210). Pure.
 *
 * The shipments say what happened to the parcel. This turns that into the one claim revenue needs: a
 * verified outcome and the date it happened. Anything that is not final stays `null` and the order stays
 * Pending, so revenue never moves on a guess (SHP-10).
 *
 *  - Every outbound shipment delivered → DELIVERED on the latest delivery date.
 *  - Delivered, then the customer's return pickup came back → RETURNED on the return date (REV-10). The
 *    delivery date is kept as `recognisedAt` so the original recognition is not lost (REV-05).
 *  - Came back after having been delivered (a delivered shipment later marked returned) → RETURNED on the
 *    return date; `recognisedAt` is the delivery date.
 *  - Came back and was never delivered (refused, return to sender) → FAILED (SHP-12).
 *  - Every shipment cancelled → CANCELLED.
 *  - Moving, partly delivered, in an exception (which can still be rescheduled), unreadable or no shipment →
 *    null. A partly delivered order is not reversed: which items came back is not known from the courier.
 */
export type VerifiedOutcome = 'DELIVERED' | 'RETURNED' | 'CANCELLED' | 'FAILED';

export type CourierRevenueReason =
  | 'DELIVERED'
  | 'CUSTOMER_RETURN_COMPLETED'
  | 'RETURNED_AFTER_DELIVERY'
  | 'RETURNED_BEFORE_DELIVERY'
  | 'CANCELLED'
  | 'PARTIALLY_DELIVERED'
  | 'EXCEPTION_NOT_FINAL'
  | 'IN_PROGRESS'
  | 'UNREADABLE'
  | 'NO_SHIPMENT';

export interface RevenueShipment {
  kind: ShipmentKind;
  status: ShipmentStatus;
  statusOccurredAt: Date | null;
  successorShipmentId?: string | null;
  /** The shipment has been in DELIVERED at some point, from its event history. */
  everDelivered: boolean;
  /** When the courier says it was delivered, from the same history. Lets a later return keep its original recognition date. */
  deliveredAt?: Date | null;
}

export interface CourierRevenueEvidence {
  verifiedOutcome: VerifiedOutcome | null;
  reason: CourierRevenueReason;
  /** When the verified outcome happened, from the courier's own clock. null when it is not known. */
  eventAt: Date | null;
  /** When revenue was first recognised, when the outcome reverses it. */
  recognisedAt: Date | null;
  customerReturnInProgress: boolean;
}

function latest(dates: Array<Date | null>): Date | null {
  const known = dates.filter((d): d is Date => d !== null);
  if (known.length === 0) return null;
  return known.reduce((a, b) => (a.getTime() >= b.getTime() ? a : b));
}

const OUTBOUND: ShipmentKind[] = ['FORWARD', 'EXCHANGE', 'UNKNOWN'];

export function deriveCourierRevenueEvidence(all: RevenueShipment[]): CourierRevenueEvidence {
  const live = all.filter((s) => !s.successorShipmentId);
  const { outcome, customerReturn } = deriveOrderOutcome(live);
  const customerReturnInProgress = customerReturn === 'IN_PROGRESS';
  const none = (reason: CourierRevenueReason): CourierRevenueEvidence => ({
    verifiedOutcome: null,
    reason,
    eventAt: null,
    recognisedAt: null,
    customerReturnInProgress,
  });

  const delivered = live.filter((s) => OUTBOUND.includes(s.kind) && s.status === 'DELIVERED');
  const deliveredAt = latest(delivered.map((s) => s.statusOccurredAt));

  switch (outcome) {
    case 'DELIVERED': {
      if (customerReturn === 'COMPLETED') {
        const returns = live.filter((s) => s.kind === 'CUSTOMER_RETURN' && s.status === 'RETURNED');
        return {
          verifiedOutcome: 'RETURNED',
          reason: 'CUSTOMER_RETURN_COMPLETED',
          eventAt: latest(returns.map((s) => s.statusOccurredAt)),
          recognisedAt: deliveredAt,
          customerReturnInProgress: false,
        };
      }
      return { verifiedOutcome: 'DELIVERED', reason: 'DELIVERED', eventAt: deliveredAt, recognisedAt: null, customerReturnInProgress };
    }
    case 'RETURNED': {
      const back = live.filter((s) => s.status === 'RETURNED' && s.kind !== 'CUSTOMER_RETURN');
      const eventAt = latest(back.map((s) => s.statusOccurredAt));
      const wasDelivered = back.some((s) => s.everDelivered);
      return wasDelivered
        ? {
            verifiedOutcome: 'RETURNED',
            reason: 'RETURNED_AFTER_DELIVERY',
            eventAt,
            recognisedAt: latest(back.map((s) => s.deliveredAt ?? null)),
            customerReturnInProgress,
          }
        : { verifiedOutcome: 'FAILED', reason: 'RETURNED_BEFORE_DELIVERY', eventAt, recognisedAt: null, customerReturnInProgress };
    }
    case 'CANCELLED':
      return {
        verifiedOutcome: 'CANCELLED',
        reason: 'CANCELLED',
        eventAt: latest(live.filter((s) => s.status === 'CANCELLED').map((s) => s.statusOccurredAt)),
        recognisedAt: null,
        customerReturnInProgress,
      };
    case 'PARTIALLY_DELIVERED':
      return none('PARTIALLY_DELIVERED');
    case 'FAILED':
      return none('EXCEPTION_NOT_FINAL');
    case 'IN_PROGRESS':
      return none('IN_PROGRESS');
    case 'UNKNOWN':
      return none('UNREADABLE');
    default:
      return none('NO_SHIPMENT');
  }
}
