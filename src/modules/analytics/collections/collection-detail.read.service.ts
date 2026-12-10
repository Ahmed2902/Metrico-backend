import { AppError } from '../../../errors/app-error.js';
import {
  collectionDetailReadRepository,
  type CollectionDetailReadRepository,
} from './collection-detail.read.repository.js';

export class CollectionDetailReadService {
  constructor(
    private readonly repository: CollectionDetailReadRepository = collectionDetailReadRepository,
  ) {}

  async read(
    storeId: string,
    collectionId: string,
    page = 1,
    limit = 50,
  ) {
    const collection = await this.repository.findCollection(storeId, collectionId);

    if (!collection) {
      throw new AppError('Collection not found', 404, 'COLLECTION_NOT_FOUND');
    }

    const { productCount, memberships } = await this.repository.findMemberships(
      collectionId,
      page,
      limit,
    );

    return {
      collection: {
        id: collection.id,
        shopifyCollectionId: collection.shopifyCollectionId,
        title: collection.title,
        handle: collection.handle,
        descriptionHtml: collection.descriptionHtml,
        imageUrl: collection.imageUrl,
        sortOrder: collection.sortOrder,
        shopifyUpdatedAt: collection.shopifyUpdatedAt,
        productCount,
      },
      membershipSnapshot: 'CURRENT' as const,
      pagination: {
        page,
        limit,
        total: productCount,
        totalPages: Math.max(1, Math.ceil(productCount / limit)),
      },
      products: memberships.map((membership) => ({
        position: membership.position,
        ...membership.product,
      })),
    };
  }
}

export const collectionDetailReadService = new CollectionDetailReadService();
