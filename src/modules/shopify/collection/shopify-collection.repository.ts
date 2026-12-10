import { prisma } from '../../../lib/prisma.js';

export class ShopifyCollectionRepository {
  findLocalCollection(storeId: string, shopifyCollectionId: string) {
    return prisma.collection.findUnique({
      where: { storeId_shopifyCollectionId: { storeId, shopifyCollectionId } },
      select: { id: true },
    });
  }

  findCollectionForMembership(storeId: string, collectionId: string) {
    return prisma.collection.findFirst({
      where: { id: collectionId, storeId, deletedAt: null },
      select: { id: true, shopifyCollectionId: true },
    });
  }

  findProductsForMembership(storeId: string, productIds: string[]) {
    return prisma.product.findMany({
      where: { id: { in: productIds }, storeId, deletedAt: null },
      select: { id: true, shopifyProductId: true },
    });
  }

  addMemberships(collectionId: string, productIds: string[]) {
    return prisma.productCollection.createMany({
      data: productIds.map((productId) => ({ collectionId, productId })),
      skipDuplicates: true,
    });
  }
}
