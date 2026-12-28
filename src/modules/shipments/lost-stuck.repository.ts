import { prisma } from '../../lib/prisma.js';
import { COURIER_HEALTH_THRESHOLDS } from './courier-health.js';
import { parcelPayment, parcelCash, parcelOrderSelect } from './parcel-cash.js';
import type { LostStuckShipment } from './lost-stuck.js';
import { HEALTH_ROW_LIMIT } from './courier-health.repository.js';

const DAY = 86_400_000;
const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));
export const OPEN_STATUSES = ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'RETURN_IN_PROGRESS', 'EXCEPTION'] as const;

export class LostStuckRepository {
  async courierConnected(storeId: string): Promise<boolean> {
    return (await prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } })) > 0;
  }

  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true, ianaTimezone: true } });
  }

  /**
   * Live shipments that may be lost or stuck: open ones past the shortest threshold, or whose courier status text mentions lost
   * or damaged. The exact thresholds are applied by the pure classifier. Oldest first, up to the health read limit.
   */
  async candidates(storeId: string, now: Date): Promise<LostStuckShipment[]> {
    const minStuck = Math.min(...Object.values(COURIER_HEALTH_THRESHOLDS.stuckDays));
    const before = new Date(now.getTime() - minStuck * DAY);
    const rows = await prisma.courierShipment.findMany({
      where: {
        storeId,
        successorShipmentId: null,
        status: { notIn: ['DELIVERED', 'CANCELLED', 'RETURNED'] },
        OR: [
          { status: { in: [...OPEN_STATUSES] }, OR: [{ statusOccurredAt: { lte: before } }, { statusOccurredAt: null, lastSeenAt: { lte: before } }] },
          { rawStatusLabel: { contains: 'lost', mode: 'insensitive' } },
          { rawStatusLabel: { contains: 'damag', mode: 'insensitive' } },
          { rawState: { contains: 'lost', mode: 'insensitive' } },
          { rawState: { contains: 'damag', mode: 'insensitive' } },
        ],
      },
      orderBy: [{ statusOccurredAt: 'asc' }, { id: 'asc' }],
      take: HEALTH_ROW_LIMIT,
      select: {
        id: true, trackingNumber: true, kind: true, status: true, rawStatusLabel: true, rawState: true, statusOccurredAt: true, lastSeenAt: true,
        codAmount: true, currencyCode: true, linkedOrderId: true,
        linkedOrder: { select: { name: true, ...parcelOrderSelect } },
        events: { orderBy: { occurredAt: 'desc' }, take: 1, select: { occurredAt: true, rawState: true, rawType: true, status: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      trackingNumber: r.trackingNumber,
      status: r.status,
      rawStatusLabel: r.rawStatusLabel,
      rawState: r.rawState,
      statusSince: r.statusOccurredAt ?? r.lastSeenAt,
      codAmount: parcelCash({ kind: r.kind, codAmount: num(r.codAmount), payment: parcelPayment(r.linkedOrder) }),
      currencyCode: r.currencyCode,
      orderId: r.linkedOrderId,
      orderName: r.linkedOrder?.name ?? null,
      lastEvent: r.events[0] ? { occurredAt: r.events[0].occurredAt, label: r.events[0].rawState || r.events[0].rawType || r.events[0].status } : null,
    }));
  }
}
