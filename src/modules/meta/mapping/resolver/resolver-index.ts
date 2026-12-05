import type { CatalogItemIdentity, MappingDataset, ShopifyVariantIdentity } from '../meta-mapping.types.js';

export const RESOLVER_VERSION = 1;
export const PRODUCT_PATH = /(?:^|\/)products\/([^/?#]+)/i;
export const COLLECTION_PATH = /(?:^|\/)collections\/([^/?#]+)/i;
export const SHOPIFY_COMPOSITE_ID = /^shopify_(?:[a-z]{2,3}_)?(\d+)_(\d+)$/i;
export const PROVIDER_ID_KEYS = new Set([
  'product_id',
  'product_ids',
  'retailer_id',
  'retailer_ids',
  'product_retailer_id',
  'product_retailer_ids',
  'content_id',
  'content_ids',
]);
export const PRODUCT_SET_KEYS = new Set(['product_set_id', 'product_set_ids']);

export interface ResolverIndex {
  hosts: Set<string>;
  variantsById: Map<string, ShopifyVariantIdentity>;
  variantsByExternalId: Map<string, ShopifyVariantIdentity[]>;
  variantsByProduct: Map<string, ShopifyVariantIdentity[]>;
  variantsByHandle: Map<string, ShopifyVariantIdentity[]>;
  variantsByProductExternalId: Map<string, ShopifyVariantIdentity[]>;
  catalogItemsByProviderId: Map<string, CatalogItemIdentity[]>;
  productTitles: Array<{ productId: string; title: string; normalized: string }>;
}

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
}

export function normalizeText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function numericTail(value: string): string | null {
  const match = value.match(/(\d+)$/);
  return match?.[1] ?? null;
}

export function addMulti<T>(map: Map<string, T[]>, key: string | null | undefined, value: T): void {
  const normalized = key?.trim();
  if (!normalized) return;
  const values = map.get(normalized) ?? [];
  values.push(value);
  map.set(normalized, values);
}

export function uniqueById<T extends { id: string }>(values: T[]): T[] {
  return [...new Map(values.map((value) => [value.id, value])).values()];
}

export function buildIndex(dataset: MappingDataset): ResolverIndex {
  const hosts = new Set<string>([normalizeHost(dataset.store.myshopifyDomain)]);
  if (dataset.store.primaryDomainHost) hosts.add(normalizeHost(dataset.store.primaryDomainHost));

  const variantsById = new Map<string, ShopifyVariantIdentity>();
  const variantsByExternalId = new Map<string, ShopifyVariantIdentity[]>();
  const variantsByProduct = new Map<string, ShopifyVariantIdentity[]>();
  const variantsByHandle = new Map<string, ShopifyVariantIdentity[]>();
  const variantsByProductExternalId = new Map<string, ShopifyVariantIdentity[]>();
  const productTitles = new Map<string, { productId: string; title: string; normalized: string }>();

  for (const variant of dataset.variants) {
    variantsById.set(variant.id, variant);
    addMulti(variantsByExternalId, variant.shopifyVariantId, variant);
    addMulti(variantsByExternalId, numericTail(variant.shopifyVariantId), variant);
    addMulti(variantsByExternalId, variant.sku, variant);

    addMulti(variantsByProduct, variant.productId, variant);
    if (variant.productHandle) addMulti(variantsByHandle, variant.productHandle.toLowerCase(), variant);

    addMulti(variantsByProductExternalId, variant.shopifyProductId, variant);
    addMulti(variantsByProductExternalId, numericTail(variant.shopifyProductId), variant);

    productTitles.set(variant.productId, {
      productId: variant.productId,
      title: variant.productTitle,
      normalized: normalizeText(variant.productTitle),
    });
  }

  const catalogItemsByProviderId = new Map<string, CatalogItemIdentity[]>();
  for (const item of dataset.catalogItems) {
    addMulti(catalogItemsByProviderId, item.metaProductItemId, item);
    addMulti(catalogItemsByProviderId, item.retailerId, item);
    addMulti(catalogItemsByProviderId, item.retailerProductGroupId, item);
  }

  return {
    hosts,
    variantsById,
    variantsByExternalId,
    variantsByProduct,
    variantsByHandle,
    variantsByProductExternalId,
    catalogItemsByProviderId,
    productTitles: [...productTitles.values()],
  };
}
