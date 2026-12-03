import { prisma } from '../../lib/prisma.js';

export class BusinessPerformanceRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: { currencyCode: true, ianaTimezone: true },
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
    }));
  }
}
