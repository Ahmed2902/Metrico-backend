import { prisma } from '../../lib/prisma.js';

export class RegionRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } });
  }

  /** Order counts per region key and status for genuine orders created in the window. Counts only, no order rows. */
  async orderCounts(storeId: string, from: Date, to: Date) {
    const rows = await prisma.orderRegion.groupBy({
      by: ['regionKey', 'status'],
      where: { storeId, order: { shopifyCreatedAt: { gte: from, lte: to }, isTest: false } },
      _count: { _all: true },
    });
    const withRegionRow = rows.reduce((sum, r) => sum + r._count._all, 0);
    const total = await prisma.order.count({ where: { storeId, shopifyCreatedAt: { gte: from, lte: to }, isTest: false } });
    return { rows: rows.map((r) => ({ regionKey: r.regionKey, status: r.status, orders: r._count._all })), withRegionRow, total };
  }
}
