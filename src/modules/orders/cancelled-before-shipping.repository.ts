import { prisma } from '../../lib/prisma.js';
import { NEVER_FULFILLED, type CancelPeriodInput } from './cancelled-before-shipping.js';

export class CancelledOrdersRepository {
  store(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } });
  }

  /** Orders created in [from, to] and, of those, the ones cancelled before any fulfilment grouped by Shopify's reason. */
  async period(storeId: string, from: Date, to: Date): Promise<CancelPeriodInput> {
    const created = { storeId, isTest: false, shopifyCreatedAt: { gte: from, lte: to } };
    const [orders, groups] = await Promise.all([
      prisma.order.count({ where: created }),
      prisma.order.groupBy({
        by: ['cancelReason'],
        where: { ...created, cancelledAt: { not: null }, OR: NEVER_FULFILLED.map((s) => ({ displayFulfillmentStatus: s })) },
        _count: { _all: true },
      }),
    ]);
    return { orders, cancelled: groups.map((g) => ({ reason: g.cancelReason, count: g._count._all })) };
  }
}
