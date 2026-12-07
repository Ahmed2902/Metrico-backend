import { prisma } from '../../lib/prisma.js';

export class DeliveryRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } });
  }

  /** Orders created in the window, test orders excluded, counted by what Shopify says. */
  async shopifyOrderCounts(storeId: string, from: Date, to: Date) {
    const base = { storeId, isTest: false, shopifyCreatedAt: { gte: from, lte: to } };
    const [fulfilment, financial, cancelled] = await Promise.all([
      prisma.order.groupBy({ by: ['displayFulfillmentStatus'], where: { ...base, cancelledAt: null }, _count: { _all: true } }),
      prisma.order.groupBy({ by: ['displayFinancialStatus'], where: { ...base, cancelledAt: null }, _count: { _all: true } }),
      prisma.order.count({ where: { ...base, cancelledAt: { not: null } } }),
    ]);
    return {
      cancelled,
      fulfilment: fulfilment.map((r) => ({ status: r.displayFulfillmentStatus, orders: r._count._all })),
      financial: financial.map((r) => ({ status: r.displayFinancialStatus, orders: r._count._all })),
    };
  }
}
