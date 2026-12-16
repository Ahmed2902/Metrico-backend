import { prisma } from '../../lib/prisma.js';
import { ORDER_NUMBER_LIMIT, type UnfulfilledOrder } from './needs-attention.js';

export class NeedsAttentionRepository {
  store(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { myshopifyDomain: true } });
  }

  /**
   * Open orders that are not cancelled, not refunded or voided, not a test and have no fulfilment, placed before `before`.
   * The oldest come first. Names only: no buyer data is selected.
   */
  async unfulfilled(storeId: string, before: Date, now: Date): Promise<{ total: number; orders: UnfulfilledOrder[] }> {
    const where = {
      storeId,
      isTest: false,
      cancelledAt: null,
      shopifyCreatedAt: { lte: before },
      OR: [{ displayFulfillmentStatus: null }, { displayFulfillmentStatus: 'UNFULFILLED' }],
      NOT: { displayFinancialStatus: { in: ['VOIDED', 'REFUNDED', 'EXPIRED'] } },
    };
    const [total, rows] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({ where, orderBy: { shopifyCreatedAt: 'asc' }, take: ORDER_NUMBER_LIMIT, select: { name: true, shopifyCreatedAt: true } }),
    ]);
    return { total, orders: rows.map((r) => ({ name: r.name, hoursOpen: (now.getTime() - r.shopifyCreatedAt.getTime()) / 3_600_000 })) };
  }
}
