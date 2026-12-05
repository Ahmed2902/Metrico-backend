import type { AdResolution, AdSuggestion, DesiredAdMapping, MappingDataset, MappingGranularity, MetaAdIdentity, ShopifyVariantIdentity } from '../meta-mapping.types.js';
import type { ResolverIndex } from './resolver-index.js';
import { PRODUCT_SET_KEYS, PROVIDER_ID_KEYS, RESOLVER_VERSION, addMulti, buildIndex, normalizeText, uniqueById } from './resolver-index.js';
import { parseStoreUrl, resolveVariantToken } from './resolver-catalog.js';

export function collectProviderIds(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectProviderIds(item, found);
    return found;
  }
  if (!value || typeof value !== 'object') return found;

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase();
    if (PROVIDER_ID_KEYS.has(normalizedKey)) {
      const values = Array.isArray(child) ? child : [child];
      for (const candidate of values) {
        if (typeof candidate === 'string' || typeof candidate === 'number') {
          const token = String(candidate).trim();
          if (token) found.add(token);
        }
      }
    }
    collectProviderIds(child, found);
  }
  return found;
}

export function collectProductSetIds(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectProductSetIds(item, found);
    return found;
  }
  if (!value || typeof value !== 'object') return found;

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase();
    if (PRODUCT_SET_KEYS.has(normalizedKey)) {
      const values = Array.isArray(child) ? child : [child];
      for (const candidate of values) {
        if (typeof candidate === 'string' || typeof candidate === 'number') {
          const token = String(candidate).trim();
          if (token) found.add(token);
        }
      }
    }
    collectProductSetIds(child, found);
  }
  return found;
}

export function destinationUrls(ad: MetaAdIdentity): string[] {
  const values: string[] = [];
  const creative = ad.creative;
  if (!creative) return values;
  for (const value of [
    creative.linkUrl,
    creative.linkDeepLinkUrl,
    creative.objectUrl,
    creative.templateUrl,
  ]) {
    if (value) values.push(value);
  }
  if (Array.isArray(creative.resolvedDestinationUrls)) {
    for (const value of creative.resolvedDestinationUrls) {
      if (typeof value === 'string' && value) values.push(value);
    }
  }
  return [...new Set(values)];
}

export function commonOptionSelector(variants: ShopifyVariantIdentity[]): Record<string, string[]> | null {
  if (variants.length < 2) return null;
  const names = new Set(variants.flatMap((variant) => variant.options.map((option) => option.name)));
  const selector: Record<string, string[]> = {};
  for (const name of names) {
    const values = new Set<string>();
    let presentInEveryVariant = true;
    for (const variant of variants) {
      const option = variant.options.find((candidate) => candidate.name === name);
      if (!option) {
        presentInEveryVariant = false;
        break;
      }
      values.add(option.value);
    }
    if (presentInEveryVariant && values.size === 1) selector[name] = [[...values][0]!];
  }
  return Object.keys(selector).length > 0 ? selector : null;
}

export function mappingsFromVariants(
  variants: ShopifyVariantIdentity[],
  source: DesiredAdMapping['source'],
  confidence: number,
  evidence: Record<string, unknown>,
  options?: {
    catalogItemIds?: string[];
    landingUrl?: string | null;
    providerProductId?: string | null;
    providerProductGroupId?: string | null;
  },
): { scope: AdResolution['scope']; mappings: DesiredAdMapping[] } {
  const uniqueVariants = uniqueById(variants);
  const byProduct = new Map<string, ShopifyVariantIdentity[]>();
  for (const variant of uniqueVariants) addMulti(byProduct, variant.productId, variant);

  if (byProduct.size > 1) {
    return {
      scope: 'MULTI_PRODUCT',
      mappings: [...byProduct.entries()].map(([productId, productVariants]) => ({
        productId,
        variantId: null,
        catalogItemId: null,
        granularity: 'PRODUCT',
        optionSelector: null,
        source,
        confidence,
        landingUrl: options?.landingUrl ?? null,
        providerProductId: options?.providerProductId ?? null,
        providerProductGroupId: options?.providerProductGroupId ?? null,
        evidence: { ...evidence, variantIds: productVariants.map((variant) => variant.id) },
      })),
    };
  }

  const [productId, productVariants] = [...byProduct.entries()][0] ?? [];
  if (!productId || !productVariants) return { scope: 'UNKNOWN', mappings: [] };
  if (productVariants.length === 1) {
    return {
      scope: 'VARIANT',
      mappings: [
        {
          productId,
          variantId: productVariants[0]!.id,
          catalogItemId: options?.catalogItemIds?.length === 1 ? options.catalogItemIds[0]! : null,
          granularity: 'VARIANT',
          optionSelector: null,
          source,
          confidence,
          landingUrl: options?.landingUrl ?? null,
          providerProductId: options?.providerProductId ?? null,
          providerProductGroupId: options?.providerProductGroupId ?? null,
          evidence,
        },
      ],
    };
  }

  const selector = commonOptionSelector(productVariants);
  const allProductVariants = uniqueVariants.every((variant) => variant.productId === productId)
    ? productVariants
    : [];
  const granularity: MappingGranularity = selector ? 'PRODUCT_OPTION' : 'PRODUCT';
  return {
    scope: selector ? 'PRODUCT_OPTION' : 'PRODUCT',
    mappings: [
      {
        productId,
        variantId: null,
        catalogItemId: options?.catalogItemIds?.length === 1 ? options.catalogItemIds[0]! : null,
        granularity,
        optionSelector: selector,
        source,
        confidence,
        landingUrl: options?.landingUrl ?? null,
        providerProductId: options?.providerProductId ?? null,
        providerProductGroupId: options?.providerProductGroupId ?? null,
        evidence: {
          ...evidence,
          matchedVariantIds: allProductVariants.map((variant) => variant.id),
        },
      },
    ],
  };
}

export function mappingsFromProductVariants(
  variants: ShopifyVariantIdentity[],
  source: DesiredAdMapping['source'],
  confidence: number,
  evidence: Record<string, unknown>,
  landingUrl: string | null,
): { scope: AdResolution['scope']; mappings: DesiredAdMapping[] } {
  const products = new Map<string, ShopifyVariantIdentity[]>();
  for (const variant of variants) addMulti(products, variant.productId, variant);
  if (products.size === 0) return { scope: 'UNKNOWN', mappings: [] };
  if (products.size > 1) {
    return {
      scope: 'MULTI_PRODUCT',
      mappings: [...products.keys()].map((productId) => ({
        productId,
        variantId: null,
        catalogItemId: null,
        granularity: 'PRODUCT',
        optionSelector: null,
        source,
        confidence,
        landingUrl,
        providerProductId: null,
        providerProductGroupId: null,
        evidence,
      })),
    };
  }
  const productId = [...products.keys()][0]!;
  return {
    scope: 'PRODUCT',
    mappings: [
      {
        productId,
        variantId: null,
        catalogItemId: null,
        granularity: 'PRODUCT',
        optionSelector: null,
        source,
        confidence,
        landingUrl,
        providerProductId: null,
        providerProductGroupId: null,
        evidence,
      },
    ],
  };
}

export function parseUrlTagIds(urlTags: string | null): string[] {
  if (!urlTags) return [];
  try {
    const params = new URLSearchParams(urlTags.replace(/^\?/, ''));
    const keys = ['variant', 'variant_id', 'product_id', 'sku', 'retailer_id', 'content_id'];
    return keys.flatMap((key) => params.getAll(key)).filter(Boolean);
  } catch {
    return [];
  }
}

export function textSuggestions(ad: MetaAdIdentity, index: ResolverIndex): AdSuggestion[] {
  const fields = [ad.name, ad.creative?.title, ad.creative?.body]
    .filter((value): value is string => Boolean(value))
    .map(normalizeText)
    .filter(Boolean);
  const suggestions: AdSuggestion[] = [];
  for (const product of index.productTitles) {
    if (product.normalized.length < 4) continue;
    const exact = fields.some((field) => field === product.normalized);
    const contained = fields.some((field) => field.includes(product.normalized));
    if (!exact && !contained) continue;
    suggestions.push({
      productId: product.productId,
      productTitle: product.title,
      confidence: exact ? 0.75 : 0.65,
      source: 'CREATIVE_TEXT',
      evidence: { resolverVersion: RESOLVER_VERSION, matchedText: product.title, exact },
    });
  }
  return suggestions.sort((left, right) => right.confidence - left.confidence).slice(0, 5);
}

export function resolveAd(ad: MetaAdIdentity, dataset: MappingDataset): AdResolution {
  const index = buildIndex(dataset);
  const structuredIds = new Set<string>();
  const productSetIds = new Set<string>();
  if (ad.creative?.productSetId) productSetIds.add(ad.creative.productSetId);
  for (const value of [
    ad.creative?.productData,
    ad.creative?.assetFeedSpec,
    ad.adSetPromotedObject,
    ad.campaignPromotedObject,
  ]) {
    collectProviderIds(value, structuredIds);
    collectProductSetIds(value, productSetIds);
  }

  if (structuredIds.size > 0) {
    const matchedItems = uniqueById(
      [...structuredIds].flatMap((providerId) => index.catalogItemsByProviderId.get(providerId) ?? []),
    );
    const mappedVariants = uniqueById(
      matchedItems.flatMap((item) =>
        item.activeMappings.flatMap((mapping) => {
          const variant = index.variantsById.get(mapping.variantId);
          return variant ? [variant] : [];
        }),
      ),
    );
    if (mappedVariants.length > 0) {
      const minCatalogConfidence = Math.min(
        ...matchedItems.flatMap((item) => item.activeMappings.map((mapping) => mapping.confidence)),
      );
      const resolved = mappingsFromVariants(
        mappedVariants,
        'CATALOG_ITEM',
        Math.min(0.99, minCatalogConfidence),
        {
          resolverVersion: RESOLVER_VERSION,
          matchedBy: 'structured_catalog_identifier',
          providerIds: [...structuredIds],
          catalogItemIds: matchedItems.map((item) => item.id),
        },
        { catalogItemIds: matchedItems.map((item) => item.id) },
      );
      return {
        ...resolved,
        confidence: Math.min(0.99, minCatalogConfidence),
        evidence: resolved.mappings[0]?.evidence ?? {
          resolverVersion: RESOLVER_VERSION,
          matchedBy: 'structured_catalog_identifier',
        },
        suggestions: [],
      };
    }
  }

  const urls = destinationUrls(ad);
  const urlVariantMatches: ShopifyVariantIdentity[] = [];
  const urlProductMatches: ShopifyVariantIdentity[] = [];
  const matchedProductUrls: string[] = [];
  let collectionUrl: string | null = null;
  let storeUrl: string | null = null;

  for (const rawUrl of urls) {
    const parsed = parseStoreUrl(rawUrl, index);
    if (parsed.kind === 'PRODUCT') {
      const productVariants = index.variantsByHandle.get(parsed.handle) ?? [];
      if (parsed.variantToken) {
        const variants = resolveVariantToken(parsed.variantToken, index).filter((variant) =>
          productVariants.some((candidate) => candidate.id === variant.id),
        );
        if (variants.length === 1) urlVariantMatches.push(variants[0]!);
      }
      if (productVariants.length > 0) {
        urlProductMatches.push(...productVariants);
        matchedProductUrls.push(rawUrl);
      }
    } else if (parsed.kind === 'COLLECTION') {
      collectionUrl ??= rawUrl;
    } else if (parsed.kind === 'STORE') {
      storeUrl ??= rawUrl;
    }
  }

  const exactUrlVariants = uniqueById(urlVariantMatches);
  if (exactUrlVariants.length > 0) {
    const resolved = mappingsFromVariants(
      exactUrlVariants,
      'URL',
      1,
      {
        resolverVersion: RESOLVER_VERSION,
        matchedBy: 'destination_variant_url',
        landingUrls: matchedProductUrls,
      },
      { landingUrl: matchedProductUrls[0] ?? null },
    );
    return {
      ...resolved,
      confidence: 1,
      evidence: resolved.mappings[0]?.evidence ?? {},
      suggestions: [],
    };
  }

  const productUrlVariants = uniqueById(urlProductMatches);
  if (productUrlVariants.length > 0) {
    const resolved = mappingsFromProductVariants(
      productUrlVariants,
      'URL',
      0.98,
      {
        resolverVersion: RESOLVER_VERSION,
        matchedBy: 'destination_product_url',
        landingUrls: matchedProductUrls,
      },
      matchedProductUrls[0] ?? null,
    );
    return {
      ...resolved,
      confidence: 0.98,
      evidence: resolved.mappings[0]?.evidence ?? {},
      suggestions: [],
    };
  }

  const tagIds = parseUrlTagIds(ad.creative?.urlTags ?? null);
  if (tagIds.length > 0) {
    const variants = uniqueById(tagIds.flatMap((token) => resolveVariantToken(token, index)));
    if (variants.length > 0) {
      const resolved = mappingsFromVariants(
        variants,
        'UTM',
        variants.length === 1 ? 0.99 : 0.95,
        {
          resolverVersion: RESOLVER_VERSION,
          matchedBy: 'url_tags_identifier',
          providerIds: tagIds,
        },
      );
      return {
        ...resolved,
        confidence: variants.length === 1 ? 0.99 : 0.95,
        evidence: resolved.mappings[0]?.evidence ?? {},
        suggestions: [],
      };
    }
  }

  if (productSetIds.size > 0) {
    return {
      scope: 'MULTI_PRODUCT',
      confidence: 0.95,
      mappings: [],
      evidence: {
        resolverVersion: RESOLVER_VERSION,
        matchedBy: 'product_set',
        productSetIds: [...productSetIds],
      },
      suggestions: [],
    };
  }

  if (collectionUrl) {
    return {
      scope: 'COLLECTION',
      confidence: 0.95,
      mappings: [],
      evidence: {
        resolverVersion: RESOLVER_VERSION,
        matchedBy: 'collection_destination',
        landingUrl: collectionUrl,
      },
      suggestions: [],
    };
  }

  if (storeUrl) {
    return {
      scope: 'STORE',
      confidence: 0.9,
      mappings: [],
      evidence: {
        resolverVersion: RESOLVER_VERSION,
        matchedBy: 'storefront_destination',
        landingUrl: storeUrl,
      },
      suggestions: [],
    };
  }

  const suggestions = textSuggestions(ad, index);
  return {
    scope: 'UNKNOWN',
    confidence: 0,
    mappings: [],
    evidence: {
      resolverVersion: RESOLVER_VERSION,
      reason: suggestions.length > 0 ? 'text_suggestion_requires_review' : 'no_deterministic_ad_match',
    },
    suggestions,
  };
}
