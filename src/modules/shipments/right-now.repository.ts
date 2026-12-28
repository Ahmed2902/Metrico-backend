import { prisma } from '../../lib/prisma.js';
import { parcelPayment, parcelCash, parcelOrderSelect } from './parcel-cash.js';
import type { RightNowShipment } from './right-now.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));

/** The most open shipments one read covers; a store beyond it is told the board is for the oldest ones. */
export const RIGHT_NOW_LIMIT = 5_000;

export interface RightNowStore {
  storeInfo(storeId: string): Promise<{ id: string } | null>;
  courierConnected(storeId: string): Promise<boolean>;
  openShipments(storeId: string): Promise<RightNowShipment[]>;
  unfulfilledOrders(storeId: string): Promise<{ unfulfilled: number; partiallyFulfilled: number }>;
}

export class PrismaRightNowStore implements RightNowStore {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true } });
  }
  async courierConnected(storeId: string) {
    return (await prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } })) > 0;
  }
  async openShipments(storeId: string): Promise<RightNowShipment[]> {
    const rows = await prisma.courierShipment.findMany({
      where: { storeId, successorShipmentId: null, status: { in: ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'RETURN_IN_PROGRESS', 'EXCEPTION'] } },
      orderBy: { createdAt: 'asc' },
      take: RIGHT_NOW_LIMIT,
      select: { status: true, kind: true, statusOccurredAt: true, lastSeenAt: true, codAmount: true, currencyCode: true, linkedOrder: { select: parcelOrderSelect } },
    });
    return rows.map((r) => ({ status: r.status, kind: r.kind, statusSince: r.statusOccurredAt ?? r.lastSeenAt, codAmount: parcelCash({ kind: r.kind, codAmount: num(r.codAmount), payment: parcelPayment(r.linkedOrder) }), currencyCode: r.currencyCode }));
  }
  async unfulfilledOrders(storeId: string) {
    const where = { storeId, isTest: false, cancelledAt: null } as const;
    const [unfulfilled, partiallyFulfilled] = await Promise.all([
      prisma.order.count({ where: { ...where, displayFulfillmentStatus: 'UNFULFILLED' } }),
      prisma.order.count({ where: { ...where, displayFulfillmentStatus: 'PARTIALLY_FULFILLED' } }),
    ]);
    return { unfulfilled, partiallyFulfilled };
  }
}
