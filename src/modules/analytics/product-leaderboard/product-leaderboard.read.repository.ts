import { prisma } from '../../../lib/prisma.js';
import { productImageUrl } from '../../../lib/product-image.js';

const productIdentitySelect = {
  id: true,
  shopifyProductId: true,
  title: true,
  handle: true,
  productType: true,
  vendor: true,
  status: true,
  tracksInventory: true,
  totalInventory: true,
} as const;

export class ProductLeaderboardReadRepository {
  getCatalogProductCount(storeId: string) {
    return prisma.product.count({
      where: { storeId, deletedAt: null },
    });
  }

  async listCatalogProductIds(storeId: string) {
    const rows = await prisma.product.findMany({ where: { storeId, deletedAt: null }, select: { id: true } });
    return rows.map((row) => row.id);
  }

  /** Featured image per product, read from the stored catalog payload. Null when the product has none. */
  async getProductImages(storeId: string, productIds: string[]) {
    if (productIds.length === 0) return new Map<string, string | null>();
    const rows = await prisma.product.findMany({
      where: { storeId, deletedAt: null, id: { in: productIds } },
      select: { id: true, rawJson: true },
    });
    return new Map(rows.map((row) => [row.id, productImageUrl(row.rawJson)] as const));
  }

  getProductsByIds(storeId: string, productIds: string[]) {
    if (productIds.length === 0) return Promise.resolve([]);
    return prisma.product.findMany({
      where: {
        storeId,
        deletedAt: null,
        id: { in: productIds },
      },
      select: productIdentitySelect,
    });
  }
}
