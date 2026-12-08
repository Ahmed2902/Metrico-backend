import { prisma } from '../../lib/prisma.js';

/** Orders per query. Large enough to keep the round trips few, small enough that the id lists Prisma builds stay short. */
const ORDER_PAGE = 2_000;

type OrderPageRow = Awaited<ReturnType<BusinessPerformanceRepository['ordersPage']>>[number];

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

  /**
   * Orders created in the instant window, with the refund total Shopify has reported. Read in pages: one query for a
   * whole year made Prisma send every order id back for the refunds and shipments, and it failed outright (stack
   * overflow) on a store with about 100,000 orders in the window (AHM-229 load test).
   */
  async orders(storeId: string, from: Date, to: Date) {
    const rows: OrderPageRow[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page: OrderPageRow[] = await this.ordersPage(storeId, from, to, cursor);
      rows.push(...page);
      if (page.length < ORDER_PAGE) break;
      cursor = page[page.length - 1]!.id;
    }
    return rows.map(({ id: _id, ...row }) => row);
  }

  private async ordersPage(storeId: string, from: Date, to: Date, cursor: string | undefined) {
    const rows = await prisma.order.findMany({
      where: { storeId, shopifyCreatedAt: { gte: from, lte: to } },
      take: ORDER_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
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
      orderBy: [{ shopifyCreatedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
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
