import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

const summarySelect = {
  id: true, type: true, periodFrom: true, periodTo: true, timezone: true, version: true, supersedesId: true,
  correctionReason: true, completeness: true, courierMode: true, createdByUserId: true, createdAt: true,
} as const;

export class ReportRepository {
  storeInfo(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { id: true, ianaTimezone: true, currencyCode: true } });
  }

  courierConnection(storeId: string) {
    return prisma.courierConnection.findFirst({ where: { storeId, provider: 'BOSTA' }, select: { status: true, lastSyncedAt: true } });
  }

  find(storeId: string, id: string) {
    return prisma.reportSnapshot.findFirst({ where: { id, storeId } });
  }

  /** Every version of one report for one period, oldest first. */
  versionsOf(storeId: string, type: string, periodFrom: Date, periodTo: Date) {
    return prisma.reportSnapshot.findMany({
      where: { storeId, type, periodFrom, periodTo },
      orderBy: { version: 'asc' },
      select: summarySelect,
    });
  }

  /** The newest version first; superseded versions only when asked for. */
  list(storeId: string, input: { type?: string; includeSuperseded: boolean; limit: number; cursor?: string }) {
    return prisma.reportSnapshot.findMany({
      where: { storeId, ...(input.type ? { type: input.type } : {}), ...(input.includeSuperseded ? {} : { corrections: { none: {} } }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      select: summarySelect,
    });
  }

  create(data: Prisma.ReportSnapshotUncheckedCreateInput) {
    return prisma.reportSnapshot.create({ data });
  }

  /** Which cost and FX inputs were in force: counts and newest timestamps, so a later change can be seen. */
  async versionMarkers(storeId: string) {
    const [cogs, items, shipping, fees, fx, stock] = await Promise.all([
      prisma.cogsOverride.aggregate({ where: { storeId }, _count: { _all: true }, _max: { createdAt: true } }),
      prisma.costItem.aggregate({ where: { storeId }, _count: { _all: true }, _max: { createdAt: true } }),
      prisma.shippingCostSetting.aggregate({ where: { storeId }, _count: { _all: true }, _max: { createdAt: true } }),
      prisma.paymentFeeRule.aggregate({ where: { storeId }, _count: { _all: true }, _max: { createdAt: true } }),
      prisma.fxRate.aggregate({ _count: { _all: true }, _max: { fetchedAt: true } }),
      // Stock orders that arrived set the unit cost, also after their prices were changed.
      prisma.stockPurchase.aggregate({ where: { storeId, costsFrom: { not: null } }, _count: { _all: true }, _max: { updatedAt: true } }),
    ]);
    const marker = (a: { _count: { _all: number }; _max: { createdAt?: Date | null; fetchedAt?: Date | null } }) => ({
      rows: a._count._all,
      newestAt: (a._max.createdAt ?? a._max.fetchedAt ?? null)?.toISOString() ?? null,
    });
    return {
      costs: { cogsOverrides: marker(cogs), customCostItems: marker(items), shippingSettings: marker(shipping), paymentFeeRules: marker(fees), stockOrders: marker({ _count: stock._count, _max: { createdAt: stock._max.updatedAt } }) },
      fx: { rates: marker(fx) },
    };
  }
}
