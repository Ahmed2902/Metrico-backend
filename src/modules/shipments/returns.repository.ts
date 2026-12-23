import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { storeDate } from '../../lib/store-dates.js';
import type { ReturnShipment } from './return-reasons.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));

/** The most closed parcels one read covers per period; a store beyond it is told the answer is for the newest ones. */
export const RETURNS_LIMIT = 10_000;

export interface ReturnsStore {
  store(storeId: string): Promise<{ ianaTimezone: string; currencyCode: string } | null>;
  courierConnected(storeId: string): Promise<boolean>;
  closed(storeId: string, from: Date, to: Date, timeZone: string): Promise<ReturnShipment[]>;
}

export class PrismaReturnsStore implements ReturnsStore {
  store(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true, currencyCode: true } });
  }
  async courierConnected(storeId: string) {
    return (await prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } })) > 0;
  }
  /**
   * Parcels that closed in the window, delivered or returned, with the bring-back fee and the last failed attempt's reason.
   * A parcel that came back is either an outgoing leg marked RETURNED, or a failed outgoing leg with a RETURN_TO_SENDER leg that ended
   * RETURNED (Bosta reports the return on that leg only). It is one return either way, dated by the leg that says it came back.
   */
  async closed(storeId: string, from: Date, to: Date, timeZone: string): Promise<ReturnShipment[]> {
    const live = { storeId, successorShipmentId: null };
    const window = { statusOccurredAt: { gte: from, lte: to } };
    const [outgoing, cameBack] = await Promise.all([
      prisma.courierShipment.findMany({
        where: { ...live, ...window, kind: { in: ['FORWARD', 'EXCHANGE'] }, status: { in: ['DELIVERED', 'RETURNED'] } },
        orderBy: { statusOccurredAt: 'desc' },
        take: RETURNS_LIMIT,
        select: legSelect,
      }),
      prisma.courierShipment.findMany({
        where: { ...live, ...window, kind: 'RETURN_TO_SENDER', status: 'RETURNED' },
        orderBy: { statusOccurredAt: 'desc' },
        take: RETURNS_LIMIT,
        select: legSelect,
      }),
    ]);
    const orderIds = [...new Set([...outgoing.filter((r) => r.status === 'RETURNED'), ...cameBack].flatMap((r) => r.linkedOrderId ?? []))];
    const orderLegs = orderIds.length
      ? await prisma.courierShipment.findMany({ where: { ...live, kind: { in: ['FORWARD', 'EXCHANGE', 'RETURN_TO_SENDER'] }, linkedOrderId: { in: orderIds } }, orderBy: { createdAt: 'asc' }, select: legSelect })
      : [];
    const legsOf = new Map<string, Leg[]>();
    for (const leg of orderLegs) legsOf.set(leg.linkedOrderId!, [...(legsOf.get(leg.linkedOrderId!) ?? []), leg]);
    return closedParcels({ outgoing, cameBack, legsOf }, timeZone);
  }
}

const legSelect = {
  id: true, kind: true, status: true, statusOccurredAt: true, destinationCity: true, destinationZone: true, shippingFeeAmount: true, linkedOrderId: true,
  events: { where: { status: { in: ['EXCEPTION', 'DELIVERY_FAILED'] } }, orderBy: { occurredAt: 'desc' }, select: { occurredAt: true, evidence: true } },
} satisfies Prisma.CourierShipmentSelect;

export type Leg = {
  id: string;
  kind: string;
  status: string;
  statusOccurredAt: Date | null;
  destinationCity: string | null;
  destinationZone?: string | null;
  shippingFeeAmount: { toString(): string } | null;
  linkedOrderId: string | null;
  events: Array<{ occurredAt: Date; evidence: unknown }>;
};

/** The courier's wording on the latest failed attempt that has any. */
function lastReason(legs: Leg[]): string | null {
  const events = legs.flatMap((leg) => leg.events).sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  for (const event of events) {
    const reason = ((event.evidence ?? {}) as Record<string, unknown>).exceptionReason;
    if (typeof reason === 'string') return reason;
  }
  return null;
}

/** City and district of one leg, always from the same leg so a district is never paired with another leg's city. */
const placeOf = (leg: Leg) => ({ city: leg.destinationCity?.trim() || null, district: leg.destinationZone?.trim() || null });

export function closedParcels(input: { outgoing: Leg[]; cameBack: Leg[]; legsOf: ReadonlyMap<string, Leg[]> }, timeZone: string): ReturnShipment[] {
  const legs = (leg: Leg) => (leg.linkedOrderId ? (input.legsOf.get(leg.linkedOrderId) ?? []) : []);
  const rows = input.outgoing.map((leg): ReturnShipment => {
    const back = leg.status === 'RETURNED' ? legs(leg).filter((l) => l.kind === 'RETURN_TO_SENDER' && l.shippingFeeAmount !== null) : [];
    return {
      date: storeDate(leg.statusOccurredAt!, timeZone),
      status: leg.status as 'DELIVERED' | 'RETURNED',
      ...placeOf(leg),
      reasonText: lastReason([leg]),
      sendFee: num(leg.shippingFeeAmount),
      returnFee: back.length ? back.reduce((sum, l) => sum + num(l.shippingFeeAmount)!, 0) : null,
    };
  });
  // Each failed outgoing leg explains one return leg, so two parcels of one order keep their own fee and reason.
  const used = new Set<string>();
  for (const back of input.cameBack) {
    const sent = legs(back).filter((l) => l.kind !== 'RETURN_TO_SENDER');
    // Already counted through its outgoing leg, or the order was delivered in full (the same answer as the order outcome).
    if (sent.some((l) => l.status === 'RETURNED') || (sent.length > 0 && sent.every((l) => l.status === 'DELIVERED'))) continue;
    const failed = sent.find((l) => l.status !== 'DELIVERED' && l.status !== 'CANCELLED' && !used.has(l.id));
    if (failed) used.add(failed.id);
    rows.push({
      date: storeDate(back.statusOccurredAt!, timeZone),
      status: 'RETURNED',
      ...(failed?.destinationCity?.trim() ? placeOf(failed) : placeOf(back)),
      reasonText: lastReason(failed ? [failed, back] : [back]),
      sendFee: failed ? num(failed.shippingFeeAmount) : null,
      returnFee: num(back.shippingFeeAmount),
    });
  }
  return rows;
}
