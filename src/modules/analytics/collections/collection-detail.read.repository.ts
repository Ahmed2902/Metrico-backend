import { prisma } from '../../../lib/prisma.js';

export class CollectionDetailReadRepository {
  findCollection(storeId: string, collectionId: string) {
    return prisma.collection.findFirst({
      where: { id: collectionId, storeId, deletedAt: null },
      select: {
        id: true,
        shopifyCollectionId: true,
        title: true,
        handle: true,
        descriptionHtml: true,
        imageUrl: true,
        sortOrder: true,
        shopifyUpdatedAt: true,
      },
    });
  }

  async findMemberships(collectionId: string, page: number, limit: number) {
    const where = {
      collectionId,
      product: { deletedAt: null },
    };
    const [productCount, memberships] = await Promise.all([
      prisma.productCollection.count({ where }),
      prisma.productCollection.findMany({
        where,
        orderBy: [{ position: 'asc' }, { product: { title: 'asc' } }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          position: true,
          product: {
            select: {
              id: true,
              shopifyProductId: true,
              title: true,
              handle: true,
              productType: true,
              vendor: true,
              status: true,
              totalInventory: true,
              tracksInventory: true,
              publishedAt: true,
            },
          },
        },
      }),
    ]);
    return { productCount, memberships };
  }
}

export const collectionDetailReadRepository = new CollectionDetailReadRepository();
