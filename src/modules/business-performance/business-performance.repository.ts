import { prisma } from '../../lib/prisma.js';

export class BusinessPerformanceRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { currencyCode: true, ianaTimezone: true },
    });
  }

  /** The store's live courier connection, if any. Its creation date is the switch date from Assumed to courier-confirmed. */
  courierConnection(storeId: string) {
    return prisma.courierConnection.findFirst({
      where: { storeId, provider: 'BOSTA', status: { in: ['ACTIVE', 'REAUTH_REQUIRED'] } },
      select: { createdAt: true },
    });
  }

  /** Orders created in the instant window, with the refund total Shopify has reported. */
  async orders(storeId: string, from: Date, to: Date) {
    const rows = await prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to } },
      select: {
        shopifyOrderId: true,
        shopifyCreatedAt: true,
        cancelledAt: true,
        isTest: true,
        isB2B: true,
        displayFinancialStatus: true,
        displayFulfillmentStatus: true,
        currencyCode: true,
        currentTotalAmount: true,
        refunds: { select: { totalRefunded: true } },
        courierShipments: {
          select: {
            kind: true,
            status: true,
            statusOccurredAt: true,
            successorShipmentId: true,
            events: { where: { status: 'DELIVERED' }, select: { occurredAt: true }, orderBy: { occurredAt: 'desc' }, take: 1 },
          },
        },
      },
      orderBy: { shopifyCreatedAt: 'asc' },
    });
    return rows.map((row) => ({
      shopifyOrderId: row.shopifyOrderId,
      shopifyCreatedAt: row.shopifyCreatedAt,
      cancelledAt: row.cancelledAt,
      isTest: row.isTest,
      isB2B: row.isB2B,
      displayFinancialStatus: row.displayFinancialStatus,
      displayFulfillmentStatus: row.displayFulfillmentStatus,
      currencyCode: row.currencyCode,
      total: row.currentTotalAmount === null ? null : Number(row.currentTotalAmount),
      refundTotals: row.refunds.map((r) =>
        r.totalRefunded === null ? null : Number(r.totalRefunded),
      ),
      shipments: row.courierShipments.map((s) => ({
        kind: s.kind,
        status: s.status,
        statusOccurredAt: s.statusOccurredAt,
        successorShipmentId: s.successorShipmentId,
        everDelivered: s.events.length > 0,
        deliveredAt: s.events[0]?.occurredAt ?? null,
      })),
    }));
  }
}
