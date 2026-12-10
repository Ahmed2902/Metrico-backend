import { prisma } from '../../lib/prisma.js';
import { COURIER_HEALTH_THRESHOLDS, type OrderFact, type ShipmentFact } from './courier-health.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));
const DAY = 86_400_000;
/** The most rows each check reads. A store beyond it is told the check covered the newest ones. */
export const HEALTH_ROW_LIMIT = 2_000;

export class CourierHealthRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true, ianaTimezone: true } });
  }

  /** The earliest an active courier connection was made, or null when the store has none. Orders before it never had a courier. */
  async courierConnectedSince(storeId: string): Promise<Date | null> {
    const row = await prisma.courierConnection.findFirst({ where: { storeId, status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
    return row?.createdAt ?? null;
  }

  async fulfilledOrdersWithoutShipment(storeId: string, since: Date, olderThan: Date): Promise<OrderFact[]> {
    const rows = await prisma.order.findMany({
      where: {
        storeId,
        isTest: false,
        cancelledAt: null,
        displayFulfillmentStatus: 'FULFILLED',
        shopifyCreatedAt: { gte: since, lte: olderThan },
        courierShipments: { none: { successorShipmentId: null, status: { not: 'CANCELLED' } } },
      },
      orderBy: { shopifyCreatedAt: 'desc' },
      take: HEALTH_ROW_LIMIT,
      select: { id: true, name: true, shopifyCreatedAt: true, currentTotalAmount: true, currencyCode: true },
    });
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.shopifyCreatedAt, totalAmount: num(r.currentTotalAmount), currencyCode: r.currencyCode }));
  }

  /**
   * Shipments a check may flag: live ones (not replaced), that are unlinked and old enough, or open and old enough, or finished,
   * or collecting cash. Coarse filters in SQL; the thresholds are applied by the pure checks.
   */
  async candidateShipments(storeId: string, now: Date): Promise<ShipmentFact[]> {
    const t = COURIER_HEALTH_THRESHOLDS;
    const minStuck = Math.min(...Object.values(t.stuckDays));
    const rows = await prisma.courierShipment.findMany({
      where: {
        storeId,
        successorShipmentId: null,
        OR: [
          { linkedOrderId: null, createdAt: { lte: new Date(now.getTime() - t.unlinkedDays * DAY) } },
          { status: { in: ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'RETURN_IN_PROGRESS', 'EXCEPTION'] }, OR: [{ statusOccurredAt: { lte: new Date(now.getTime() - minStuck * DAY) } }, { statusOccurredAt: null, lastSeenAt: { lte: new Date(now.getTime() - minStuck * DAY) } }] },
          { status: { in: ['DELIVERED', 'DELIVERY_FAILED', 'RETURNED'] }, shippingFeeAmount: null },
          { codAmount: { not: null }, linkedOrderId: { not: null } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: HEALTH_ROW_LIMIT,
      select: {
        id: true, trackingNumber: true, kind: true, status: true, statusOccurredAt: true, lastSeenAt: true, createdAt: true, shippingFeeAmount: true, codAmount: true, currencyCode: true, linkedOrderId: true,
        linkedOrder: { select: { name: true, currentTotalAmount: true, currencyCode: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      trackingNumber: r.trackingNumber,
      kind: r.kind,
      status: r.status,
      statusSince: r.statusOccurredAt ?? r.lastSeenAt,
      createdAt: r.createdAt,
      shippingFee: num(r.shippingFeeAmount),
      codAmount: num(r.codAmount),
      currencyCode: r.currencyCode,
      linkedOrderId: r.linkedOrderId,
      linkedOrderName: r.linkedOrder?.name ?? null,
      linkedOrderTotal: num(r.linkedOrder?.currentTotalAmount ?? null),
      linkedOrderCurrency: r.linkedOrder?.currencyCode ?? null,
    }));
  }
}
