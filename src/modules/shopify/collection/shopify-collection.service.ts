import { AppError } from '../../../errors/app-error.js';
import { invalidateStoreDecisionCaches } from '../../../lib/store-decision-cache.js';
import { ShopifyCatalogRepository } from '../catalog/shopify-catalog.repository.js';
import { ShopifyRepository } from '../shopify.repository.js';
import { ShopifyCollectionRepository } from './shopify-collection.repository.js';
import { shopifyCollectionSchema } from '../shopify.schema.js';
import { ShopifyApiService } from '../shared/shopify-api.service.js';
import { ShopifyAuthService } from '../shared/shopify-auth.service.js';

const COLLECTION_CREATE_MUTATION = `#graphql
  mutation StrideCollectionCreate($collection: CollectionCreateInput!) {
    collectionCreate(collection: $collection) {
      collection {
        id
        title
        handle
        descriptionHtml
        sortOrder
        updatedAt
        image { url }
      }
      userErrors { field message }
    }
  }
`;

const PRODUCT_COLLECTION_MEMBERSHIP_QUERY = `#graphql
  query StrideProductCollectionMembership($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        collections(first: 250) {
          nodes { id }
        }
      }
    }
  }
`;

const COLLECTION_ADD_PRODUCTS_MUTATION = `#graphql
  mutation StrideCollectionAddProducts($id: ID!, $productIds: [ID!]!) {
    collectionAddProducts(id: $id, productIds: $productIds) {
      userErrors { field message }
    }
  }
`;

type CollectionCreateResponse = {
  collectionCreate?: {
    collection?: unknown | null;
    userErrors?: Array<{ field?: string[] | null; message: string }>;
  } | null;
};

type ProductCollectionMembershipResponse = {
  nodes?: Array<{
    id?: string | null;
    collections?: { nodes?: Array<{ id?: string | null }> | null } | null;
  } | null> | null;
};

type CollectionAddProductsResponse = {
  collectionAddProducts?: {
    userErrors?: Array<{ field?: string[] | null; message: string }>;
  } | null;
};

export class ShopifyCollectionService {
  private readonly repository: ShopifyRepository;
  private readonly apiService: ShopifyApiService;
  private readonly authService: ShopifyAuthService;
  private readonly catalogRepository: ShopifyCatalogRepository;
  private readonly collectionRepository: ShopifyCollectionRepository;

  constructor(input?: {
    repository?: ShopifyRepository;
    apiService?: ShopifyApiService;
    authService?: ShopifyAuthService;
    catalogRepository?: ShopifyCatalogRepository;
    collectionRepository?: ShopifyCollectionRepository;
  }) {
    this.repository = input?.repository ?? new ShopifyRepository();
    this.apiService = input?.apiService ?? new ShopifyApiService(this.repository);
    this.authService =
      input?.authService ?? new ShopifyAuthService(this.repository, this.apiService);
    this.catalogRepository = input?.catalogRepository ?? new ShopifyCatalogRepository();
    this.collectionRepository = input?.collectionRepository ?? new ShopifyCollectionRepository();
  }

  async create(storeId: string, title: string) {
    const store = await this.requireWritableStore(storeId);
    const connection = store.shopifyConnection!;
    const accessToken = await this.authService.resolveAccessToken(
      store.myshopifyDomain,
      connection,
    );
    const response = await this.apiService.requestAdminGraphql<CollectionCreateResponse>({
      shop: store.myshopifyDomain,
      accessToken,
      apiVersion: connection.apiVersion,
      connectionId: connection.id,
      query: COLLECTION_CREATE_MUTATION,
      variables: { collection: { title } },
    });

    const result = response.collectionCreate;
    const errors = result?.userErrors ?? [];
    if (errors.length > 0) {
      throw new AppError(
        errors[0]?.message ?? 'Shopify rejected the collection',
        422,
        'SHOPIFY_COLLECTION_CREATE_FAILED',
        { userErrors: errors.slice(0, 5) },
      );
    }

    const collection = shopifyCollectionSchema.safeParse(result?.collection);
    if (!collection.success) {
      throw new AppError(
        'Shopify collection creation returned an unexpected response',
        502,
        'SHOPIFY_BAD_RESPONSE',
      );
    }

    await this.catalogRepository.persistCollections(storeId, [collection.data]);
    const localCollection = await this.collectionRepository.findLocalCollection(
      storeId,
      collection.data.id,
    );
    if (!localCollection) {
      throw new AppError(
        'The collection was created in Shopify but Metrico could not read the synchronized record.',
        500,
        'SHOPIFY_COLLECTION_LOCAL_SYNC_FAILED',
      );
    }

    await invalidateStoreDecisionCaches(storeId);

    return {
      collection: {
        id: localCollection.id,
        shopifyCollectionId: collection.data.id,
        title: collection.data.title,
        handle: collection.data.handle ?? null,
      },
    };
  }

  async addProducts(storeId: string, collectionId: string, productIds: string[]) {
    const store = await this.requireWritableStore(storeId);
    const connection = store.shopifyConnection!;
    const [collection, products] = await Promise.all([
      this.collectionRepository.findCollectionForMembership(storeId, collectionId),
      this.collectionRepository.findProductsForMembership(storeId, productIds),
    ]);

    if (!collection) throw new AppError('Collection not found', 404, 'COLLECTION_NOT_FOUND');
    if (products.length !== productIds.length) {
      throw new AppError(
        'One or more selected products do not belong to this store or are no longer available',
        404,
        'PRODUCT_NOT_FOUND',
      );
    }

    const accessToken = await this.authService.resolveAccessToken(
      store.myshopifyDomain,
      connection,
    );
    const membershipResponse =
      await this.apiService.requestAdminGraphql<ProductCollectionMembershipResponse>({
        shop: store.myshopifyDomain,
        accessToken,
        apiVersion: connection.apiVersion,
        connectionId: connection.id,
        query: PRODUCT_COLLECTION_MEMBERSHIP_QUERY,
        variables: { ids: products.map((product) => product.shopifyProductId) },
      });

    const remoteMembers = new Set(
      (membershipResponse.nodes ?? [])
        .filter((node): node is NonNullable<typeof node> => Boolean(node?.id))
        .filter((node) =>
          (node.collections?.nodes ?? []).some(
            (remoteCollection) => remoteCollection.id === collection.shopifyCollectionId,
          ),
        )
        .map((node) => node.id!),
    );
    const productsToAdd = products.filter(
      (product) => !remoteMembers.has(product.shopifyProductId),
    );

    if (productsToAdd.length > 0) {
      const response = await this.apiService.requestAdminGraphql<CollectionAddProductsResponse>({
        shop: store.myshopifyDomain,
        accessToken,
        apiVersion: connection.apiVersion,
        connectionId: connection.id,
        query: COLLECTION_ADD_PRODUCTS_MUTATION,
        variables: {
          id: collection.shopifyCollectionId,
          productIds: productsToAdd.map((product) => product.shopifyProductId),
        },
      });

      const errors = response.collectionAddProducts?.userErrors ?? [];
      if (errors.length > 0) {
        throw new AppError(
          errors[0]?.message ?? 'Shopify rejected the collection membership update',
          422,
          'SHOPIFY_COLLECTION_ADD_PRODUCTS_FAILED',
          { userErrors: errors.slice(0, 5) },
        );
      }
    }

    // Shopify is authoritative for the mutation decision. The local join is repaired after
    // verifying the remote state so stale local membership can never suppress a Shopify write.
    await this.collectionRepository.addMemberships(
      collection.id,
      products.map((product) => product.id),
    );
    await invalidateStoreDecisionCaches(storeId);

    return { added: productsToAdd.length };
  }

  private async requireWritableStore(storeId: string) {
    const store = await this.repository.findConnectionForSync(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const connection = store.shopifyConnection;
    if (!connection) {
      throw new AppError('Shopify is not connected for this store', 409, 'SHOPIFY_NOT_CONNECTED');
    }
    if (connection.status !== 'ACTIVE') {
      throw new AppError(
        'Shopify connection requires merchant attention',
        409,
        'SHOPIFY_CONNECTION_INACTIVE',
      );
    }
    if (!connection.scopes.includes('write_products')) {
      throw new AppError(
        'Managing Shopify collections requires write_products. Reconnect Shopify once to approve the collection-management permission.',
        409,
        'SHOPIFY_COLLECTION_WRITE_SCOPE_REQUIRED',
      );
    }
    return store;
  }
}

export const shopifyCollectionService = new ShopifyCollectionService();
