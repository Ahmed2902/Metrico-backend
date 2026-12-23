import { prisma } from '../../lib/prisma.js';
import { isCodGateway } from '../costs/index.js';
import type { OpenOrder, PastOrder } from './refusal-risk.js';

/** The most open orders, newest first, one read covers. */
export const OPEN_ORDER_LIMIT = 1_000;

export class RefusalRiskRepository {
  async store(storeId: string) {
    const [store, couriers] = await Promise.all([
      prisma.store.findUnique({ where: { id: storeId }, select: { id: true } }),
      prisma.courierConnection.count({ where: { storeId, status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } } }),
    ]);
    return store ? { courierConnected: couriers > 0 } : null;
  }

  /** Cash-on-delivery orders that have not shipped: the only ones the merchant can still call about. */
  async openCodOrders(storeId: string): Promise<{ orders: OpenOrder[]; truncated: boolean }> {
    const rows = await prisma.order.findMany({
      where: {
        storeId,
        isTest: false,
        cancelledAt: null,
        AND: [
          { OR: [{ displayFulfillmentStatus: null }, { displayFulfillmentStatus: 'UNFULFILLED' }] },
          { OR: [{ displayFinancialStatus: null }, { displayFinancialStatus: { notIn: ['PAID', 'VOIDED', 'REFUNDED', 'EXPIRED'] } }] },
        ],
        courierShipments: { none: { successorShipmentId: null, status: { not: 'CANCELLED' } } },
      },
      orderBy: [{ shopifyCreatedAt: 'desc' }, { id: 'asc' }],
      take: OPEN_ORDER_LIMIT + 1,
      select: { id: true, name: true, shopifyCreatedAt: true, customerKey: true, paymentGateways: { select: { gatewayKey: true } } },
    });
    return {
      truncated: rows.length > OPEN_ORDER_LIMIT,
      orders: rows
        .slice(0, OPEN_ORDER_LIMIT)
        .filter((r) => r.paymentGateways.some((g) => isCodGateway(g.gatewayKey)))
        .map((r) => ({ id: r.id, name: r.name, createdAt: r.shopifyCreatedAt, buyer: r.customerKey })),
    };
  }

  async history(storeId: string, buyers: string[], since: Date): Promise<PastOrder[]> {
    if (buyers.length === 0) return [];
    const rows = await prisma.order.findMany({
      where: { storeId, isTest: false, customerKey: { in: buyers }, shopifyCreatedAt: { gte: since }, courierShipments: { some: { status: { in: ['DELIVERED', 'RETURNED'] } } } },
      select: {
        id: true,
        shopifyCreatedAt: true,
        customerKey: true,
        courierShipments: {
          select: { kind: true, status: true, statusOccurredAt: true, successorShipmentId: true, events: { where: { status: { in: ['DELIVERED', 'EXCEPTION', 'DELIVERY_FAILED'] } }, orderBy: { occurredAt: 'desc' }, select: { status: true, occurredAt: true, evidence: true } } },
        },
      },
    });
    return rows.map((row) => {
      const failures = row.courierShipments.flatMap((s) => s.events).filter((e) => e.status !== 'DELIVERED').sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
      const reason = failures.map((e) => ((e.evidence ?? {}) as Record<string, unknown>).exceptionReason).find((r): r is string => typeof r === 'string');
      return {
        id: row.id,
        createdAt: row.shopifyCreatedAt,
        buyer: row.customerKey!,
        reasonText: reason ?? null,
        shipments: row.courierShipments.map((s) => {
          const delivered = s.events.find((e) => e.status === 'DELIVERED');
          return { kind: s.kind, status: s.status, statusOccurredAt: s.statusOccurredAt, successorShipmentId: s.successorShipmentId, everDelivered: delivered !== undefined, deliveredAt: delivered?.occurredAt ?? null };
        }),
      };
    });
  }
}
