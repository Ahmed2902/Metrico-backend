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
  /** Delivered and returned delivery legs that closed in the window, with the bring-back fee and the last failed attempt's reason. */
  async closed(storeId: string, from: Date, to: Date, timeZone: string): Promise<ReturnShipment[]> {
    const rows = await prisma.courierShipment.findMany({
      where: { storeId, successorShipmentId: null, kind: { in: ['FORWARD', 'EXCHANGE'] }, status: { in: ['DELIVERED', 'RETURNED'] }, statusOccurredAt: { gte: from, lte: to } },
      orderBy: { statusOccurredAt: 'desc' },
      take: RETURNS_LIMIT,
      select: {
        status: true, statusOccurredAt: true, destinationCity: true, shippingFeeAmount: true, linkedOrderId: true,
        events: { where: { status: 'EXCEPTION' }, orderBy: { occurredAt: 'desc' }, take: 1, select: { evidence: true } },
      },
    });
    const orderIds = [...new Set(rows.filter((r) => r.status === 'RETURNED' && r.linkedOrderId).map((r) => r.linkedOrderId!))];
    const returnLegs = orderIds.length
      ? await prisma.courierShipment.findMany({ where: { storeId, successorShipmentId: null, kind: 'RETURN_TO_SENDER', linkedOrderId: { in: orderIds } }, select: { linkedOrderId: true, shippingFeeAmount: true } })
      : [];
    const returnFee = new Map<string, number | null>();
    for (const leg of returnLegs) {
      const fee = num(leg.shippingFeeAmount);
      returnFee.set(leg.linkedOrderId!, fee === null ? (returnFee.get(leg.linkedOrderId!) ?? null) : (returnFee.get(leg.linkedOrderId!) ?? 0) + fee);
    }
    return rows.map((r) => {
      const evidence = (r.events[0]?.evidence ?? {}) as Record<string, unknown>;
      return {
        date: storeDate(r.statusOccurredAt!, timeZone),
        status: r.status as 'DELIVERED' | 'RETURNED',
        city: r.destinationCity?.trim() || null,
        reasonText: typeof evidence.exceptionReason === 'string' ? evidence.exceptionReason : null,
        sendFee: num(r.shippingFeeAmount),
        returnFee: r.linkedOrderId ? (returnFee.get(r.linkedOrderId) ?? null) : null,
      };
    });
  }
}
