import { livePrisma } from '../../lib/prisma.js';
import { DEMO_PRODUCT_LIMIT } from './demo.config.js';

export class DemoCatalogRepository {
  findStore(storeId: string) {
    return livePrisma.store.findUnique({
      where: { id: storeId },
      select: {
        id: true,
        name: true,
        shopifyShopId: true,
        myshopifyDomain: true,
        currencyCode: true,
        ianaTimezone: true,
      },
    });
  }

  findProducts(storeId: string) {
    return livePrisma.product.findMany({
      where: { storeId, deletedAt: null, variants: { some: { storeId, deletedAt: null } } },
      select: {
        id: true,
        shopifyProductId: true,
        title: true,
        handle: true,
        rawJson: true,
        variants: {
          where: { storeId, deletedAt: null },
          select: { id: true, shopifyVariantId: true, title: true, price: true, sku: true },
          orderBy: { id: 'asc' },
          take: 1,
        },
      },
      orderBy: { id: 'asc' },
      take: DEMO_PRODUCT_LIMIT,
    });
  }
}

export const demoCatalogRepository = new DemoCatalogRepository();
