import { prisma } from '../../../lib/prisma.js';

const snapshotSelect = {
  inventoryItemId: true,
  locationId: true,
  available: true,
  incoming: true,
  committed: true,
  onHand: true,
  observedAt: true,
} as const;

function inventoryRelationWhere(storeId: string, productId: string) {
  return {
    inventoryItem: {
      storeId,
      deletedAt: null,
      variant: { productId, deletedAt: null },
    },
    location: { storeId, deletedAt: null },
  } as const;
}

export class ProductDetailSupportRepository {
  async catalogPage(storeId: string, query: { page: number; limit: number; search?: string }) {
    const where = {
      storeId,
      deletedAt: null,
      ...(query.search ? { title: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.product.findMany({
        where,
        select: { id: true, title: true, rawJson: true },
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.product.count({ where }),
    ]);
    return { rows, total };
  }

  findImages(storeId: string, productIds: string[]) {
    return prisma.product.findMany({
      where: { storeId, id: { in: productIds }, deletedAt: null },
      select: { id: true, rawJson: true },
    });
  }

  findStoreTimezoneAndProduct(storeId: string, productId: string) {
    return Promise.all([
      prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } }),
      prisma.product.findFirst({
        where: { id: productId, storeId, deletedAt: null },
        select: { id: true, title: true },
      }),
    ]);
  }

  /** Latest balance before the window, one row per inventory item and location. */
  findInventoryBaseline(storeId: string, productId: string, before: Date) {
    return prisma.inventorySnapshot.findMany({
      where: { observedAt: { lt: before }, ...inventoryRelationWhere(storeId, productId) },
      select: snapshotSelect,
      orderBy: [{ inventoryItemId: 'asc' }, { locationId: 'asc' }, { observedAt: 'desc' }],
      distinct: ['inventoryItemId', 'locationId'],
    });
  }

  findInventoryUpdates(storeId: string, productId: string, from: Date, to: Date) {
    return prisma.inventorySnapshot.findMany({
      where: { observedAt: { gte: from, lte: to }, ...inventoryRelationWhere(storeId, productId) },
      select: snapshotSelect,
      orderBy: { observedAt: 'asc' },
    });
  }
}

export const productDetailSupportRepository = new ProductDetailSupportRepository();
