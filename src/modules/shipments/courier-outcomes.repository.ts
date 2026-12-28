import type { CountedOrderWhere } from '../../lib/closed-parcels.js';
import { prisma } from '../../lib/prisma.js';
import { parcelPayment, parcelCash, parcelOrderSelect } from './parcel-cash.js';
import type { OutcomeOrder } from './courier-outcomes.js';
import type { RevenueShipment } from './courier-revenue.js';

const num = (value: { toString(): string } | null) => (value === null ? null : Number(value.toString()));
/** The most orders one read covers. A store beyond it is told the answer is for the newest ones. */
export const OUTCOME_ORDER_LIMIT = 5_000;
const SHIPMENT_PAGE = 5_000;

export class CourierOutcomesRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true, ianaTimezone: true } });
  }

  async storeCurrency(storeId: string): Promise<string | null> {
    const row = await prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true } });
    return row?.currencyCode ?? null;
  }

  async courierConnectedSince(storeId: string): Promise<Date | null> {
    const row = await prisma.courierConnection.findFirst({
      where: { storeId, status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    return row?.createdAt ?? null;
  }

  /**
   * Real orders created in the window, newest first, with what the courier says about them. A cancelled one counts only when its parcel came
   * back: a refused order is often cancelled in Shopify afterwards, and leaving it out would make the refusal rate too low (as in Money, REV-16).
   */
  async orders(storeId: string, from: Date, to: Date): Promise<{ orders: Array<OutcomeOrder & { regionKey: string | null }>; truncated: boolean }> {
    const rows = await prisma.order.findMany({
      where: { storeId, isTest: false, shopifyCreatedAt: { gte: from, lte: to }, OR: [{ cancelledAt: null }, { courierShipments: { some: { storeId, status: 'RETURNED' } } }] },
      orderBy: { shopifyCreatedAt: 'desc' },
      take: OUTCOME_ORDER_LIMIT + 1,
      select: {
        id: true,
        shopifyCreatedAt: true,
        region: { select: { regionKey: true } },
        ...parcelOrderSelect,
        lineItems: { select: { productId: true, title: true } },
        courierShipments: {
          select: {
            kind: true,
            status: true,
            statusOccurredAt: true,
            successorShipmentId: true,
            codAmount: true,
            currencyCode: true,
            shippingFeeAmount: true,
            events: { where: { status: 'DELIVERED' }, select: { occurredAt: true }, orderBy: { occurredAt: 'desc' }, take: 1 },
          },
        },
      },
    });
    const truncated = rows.length > OUTCOME_ORDER_LIMIT;
    return {
      truncated,
      orders: rows.slice(0, OUTCOME_ORDER_LIMIT).map((row) => ({
        orderId: row.id,
        orderCreatedAt: row.shopifyCreatedAt,
        regionKey: row.region?.regionKey ?? null,
        regionName: null,
        products: [...new Map(row.lineItems.filter((l) => l.productId).map((l) => [l.productId!, { productId: l.productId!, title: l.title }])).values()],
        shipments: row.courierShipments.map((s) => ({
          kind: s.kind,
          status: s.status,
          statusOccurredAt: s.statusOccurredAt,
          successorShipmentId: s.successorShipmentId,
          everDelivered: s.events.length > 0,
          deliveredAt: s.events[0]?.occurredAt ?? null,
          codAmount: parcelCash({ kind: s.kind, codAmount: num(s.codAmount), payment: parcelPayment(row) }),
          currencyCode: s.currencyCode,
          shippingFee: num(s.shippingFeeAmount),
        })),
      })),
    };
  }

  /**
   * The parcels of every real order created in the window, by order, with only what an outcome needs. No limit: profit is worked out
   * from it, and a part of the orders would be a wrong profit. `counted` says which orders count.
   */
  async orderShipments(storeId: string, from: Date, to: Date, counted: CountedOrderWhere): Promise<Map<string, RevenueShipment[]>> {
    const out = new Map<string, RevenueShipment[]>();
    let after: string | undefined;
    for (;;) {
      const page = await prisma.courierShipment.findMany({
        where: { storeId, linkedOrder: { storeId, isTest: false, shopifyCreatedAt: { gte: from, lte: to }, ...counted } },
        orderBy: { id: 'asc' },
        take: SHIPMENT_PAGE,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        select: {
          id: true, linkedOrderId: true, kind: true, status: true, statusOccurredAt: true, successorShipmentId: true,
          events: { where: { status: 'DELIVERED' }, select: { occurredAt: true }, orderBy: { occurredAt: 'desc' }, take: 1 },
        },
      });
      for (const { id: _id, linkedOrderId, events, ...leg } of page)
        out.set(linkedOrderId!, [...(out.get(linkedOrderId!) ?? []), { ...leg, everDelivered: events.length > 0, deliveredAt: events[0]?.occurredAt ?? null }]);
      if (page.length < SHIPMENT_PAGE) return out;
      after = page.at(-1)!.id;
    }
  }

  /** Live shipments in the window that no order has claimed yet. */
  unmatchedShipments(storeId: string, from: Date, to: Date) {
    return prisma.courierShipment.count({
      where: { storeId, linkedOrderId: null, successorShipmentId: null, kind: { not: 'CASH_COLLECTION' }, status: { not: 'CANCELLED' }, createdAt: { gte: from, lte: to } },
    });
  }
}
