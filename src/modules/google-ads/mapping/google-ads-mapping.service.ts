import { deterministicUuid } from '../shared/google-ads.utils.js';
import {
  googleAdsMappingRepository,
  type GoogleAdsMappingRepository,
} from './google-ads-mapping.repository.js';

const PRODUCT_PATH = /(?:^|\/)products\/([^/?#]+)/i;
const COLLECTION_PATH = /(?:^|\/)collections\/([^/?#]+)/i;

function normalizeHost(host: string) {
  return host.toLowerCase().replace(/^www\./, '');
}

function numericTail(value: string) {
  return value.match(/(\d+)$/)?.[1] ?? value;
}

function parseStoreUrl(rawUrl: string, hosts: Set<string>) {
  try {
    const url = new URL(rawUrl);
    if (!hosts.has(normalizeHost(url.hostname))) return { kind: 'EXTERNAL' as const };
    const productHandle = url.pathname.match(PRODUCT_PATH)?.[1];
    if (productHandle) {
      return {
        kind: 'PRODUCT' as const,
        handle: decodeURIComponent(productHandle).toLowerCase(),
        variant: url.searchParams.get('variant'),
      };
    }
    const collectionHandle = url.pathname.match(COLLECTION_PATH)?.[1];
    if (collectionHandle) {
      return {
        kind: 'COLLECTION' as const,
        handle: decodeURIComponent(collectionHandle).toLowerCase(),
      };
    }
    return { kind: 'OTHER' as const };
  } catch {
    return { kind: 'INVALID' as const };
  }
}

/**
 * Projects only deterministic Google final-URL evidence into canonical Product × Ads mappings.
 * PMax Asset Groups intentionally remain outside the adId-based mapping tables: Metrico must not
 * fabricate an AdvertisingAd merely to allocate Shopping/PMax spend.
 */
export class GoogleAdsMappingService {
  constructor(
    private readonly repository: GoogleAdsMappingRepository = googleAdsMappingRepository,
  ) {}

  async projectDeterministicFinalUrls(storeId: string) {
    const [store, ads, products, collections, confirmedProducts, confirmedCollections] =
      await this.repository.loadProjectionInputs(storeId);

    if (!store) return { productMappings: 0, collectionMappings: 0, unmappedAds: ads.length };

    const hosts = new Set(
      [store.myshopifyDomain, store.primaryDomainHost]
        .filter((value): value is string => Boolean(value))
        .map(normalizeHost),
    );
    const productsByHandle = new Map<string, typeof products>();
    for (const product of products) {
      const handle = product.handle?.toLowerCase();
      if (!handle) continue;
      const current = productsByHandle.get(handle) ?? [];
      current.push(product);
      productsByHandle.set(handle, current);
    }
    const collectionsByHandle = new Map<string, typeof collections>();
    for (const collection of collections) {
      const handle = collection.handle?.toLowerCase();
      if (!handle) continue;
      const current = collectionsByHandle.get(handle) ?? [];
      current.push(collection);
      collectionsByHandle.set(handle, current);
    }
    const protectedAdIds = new Set([
      ...confirmedProducts.map((mapping) => mapping.adId),
      ...confirmedCollections.map((mapping) => mapping.adId),
    ]);

    const now = new Date();
    let productMappings = 0;
    let collectionMappings = 0;
    let unmappedAds = 0;

    await this.repository.inTransaction(storeId, async (writer) => {
      await writer.expireLandingPageMappings(now);
      await writer.resetTargetScopes(
        ads.map((ad) => ad.id),
        [...protectedAdIds],
      );

      for (const ad of ads) {
        if (!ad.landingPageUrl) continue;
        const parsed = parseStoreUrl(ad.landingPageUrl, hosts);
        if (parsed.kind === 'PRODUCT') {
          const candidates = productsByHandle.get(parsed.handle) ?? [];
          if (candidates.length !== 1) {
            unmappedAds += 1;
            continue;
          }
          const product = candidates[0]!;
          let variantId: string | null = null;
          if (parsed.variant) {
            const requested = numericTail(parsed.variant);
            const variants = product.variants.filter(
              (variant) => numericTail(variant.shopifyVariantId) === requested,
            );
            if (variants.length !== 1) {
              unmappedAds += 1;
              continue;
            }
            variantId = variants[0]!.id;
          }
          const mappingId = deterministicUuid(
            'GOOGLE_ADS_PRODUCT_MAPPING',
            ad.id,
            product.id,
            variantId ?? 'PRODUCT',
          );
          await writer.upsertProductMapping({
            id: mappingId,
            adId: ad.id,
            productId: product.id,
            variantId,
            landingUrl: ad.landingPageUrl,
            now,
          });
          if (!protectedAdIds.has(ad.id)) {
            await writer.markTargetScope(ad.id, variantId ? 'VARIANT' : 'PRODUCT', ad.landingPageUrl);
          }
          productMappings += 1;
          continue;
        }

        if (parsed.kind === 'COLLECTION') {
          const candidates = collectionsByHandle.get(parsed.handle) ?? [];
          if (candidates.length !== 1) {
            unmappedAds += 1;
            continue;
          }
          const collection = candidates[0]!;
          const mappingId = deterministicUuid(
            'GOOGLE_ADS_COLLECTION_MAPPING',
            ad.id,
            collection.id,
          );
          await writer.upsertCollectionMapping({
            id: mappingId,
            adId: ad.id,
            collectionId: collection.id,
            landingUrl: ad.landingPageUrl,
            now,
          });
          if (!protectedAdIds.has(ad.id)) {
            await writer.markTargetScope(ad.id, 'COLLECTION', ad.landingPageUrl);
          }
          collectionMappings += 1;
          continue;
        }

        unmappedAds += 1;
      }
    });

    return { productMappings, collectionMappings, unmappedAds };
  }
}

export const googleAdsMappingService = new GoogleAdsMappingService();
