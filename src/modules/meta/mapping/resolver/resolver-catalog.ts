import type { CatalogItemIdentity, CatalogResolution, MappingDataset, ShopifyVariantIdentity } from '../meta-mapping.types.js';
import type { ResolverIndex } from './resolver-index.js';
import { COLLECTION_PATH, PRODUCT_PATH, RESOLVER_VERSION, SHOPIFY_COMPOSITE_ID, buildIndex, normalizeHost, numericTail, uniqueById } from './resolver-index.js';

export function resolveCompositeVariant(
  token: string,
  index: ResolverIndex,
): ShopifyVariantIdentity[] {
  const match = token.match(SHOPIFY_COMPOSITE_ID);
  if (!match) return [];
  const [, productNumericId, variantNumericId] = match;
  const candidates = index.variantsByExternalId.get(variantNumericId!) ?? [];
  return candidates.filter(
    (variant) => numericTail(variant.shopifyProductId) === productNumericId,
  );
}

export function resolveVariantToken(token: string, index: ResolverIndex): ShopifyVariantIdentity[] {
  const normalized = token.trim();
  if (!normalized) return [];
  const direct = index.variantsByExternalId.get(normalized) ?? [];
  const composite = resolveCompositeVariant(normalized, index);
  return uniqueById([...direct, ...composite]);
}

export function resolveProductToken(token: string, index: ResolverIndex): ShopifyVariantIdentity[] {
  const normalized = token.trim();
  if (!normalized) return [];
  const direct = index.variantsByProductExternalId.get(normalized) ?? [];
  const composite = normalized.match(SHOPIFY_COMPOSITE_ID);
  if (composite) {
    return uniqueById([
      ...direct,
      ...(index.variantsByProductExternalId.get(composite[1]!) ?? []),
    ]);
  }
  return uniqueById(direct);
}

export function parseStoreUrl(rawUrl: string, index: ResolverIndex) {
  try {
    const url = new URL(rawUrl);
    if (!index.hosts.has(normalizeHost(url.hostname))) return { kind: 'EXTERNAL' as const, url };

    const productMatch = url.pathname.match(PRODUCT_PATH);
    if (productMatch?.[1]) {
      return {
        kind: 'PRODUCT' as const,
        url,
        handle: decodeURIComponent(productMatch[1]).toLowerCase(),
        variantToken: url.searchParams.get('variant'),
      };
    }

    const collectionMatch = url.pathname.match(COLLECTION_PATH);
    if (collectionMatch?.[1]) {
      return {
        kind: 'COLLECTION' as const,
        url,
        handle: decodeURIComponent(collectionMatch[1]).toLowerCase(),
      };
    }

    const path = url.pathname.replace(/\/+$/, '');
    return path === '' ? { kind: 'STORE' as const, url } : { kind: 'OTHER' as const, url };
  } catch {
    return { kind: 'INVALID' as const, url: null };
  }
}

export function optionAliases(item: CatalogItemIdentity): Array<{ aliases: string[]; value: string }> {
  const hints: Array<{ aliases: string[]; value: string }> = [];
  if (item.color) hints.push({ aliases: ['color', 'colour'], value: item.color });
  if (item.size) hints.push({ aliases: ['size'], value: item.size });
  if (item.pattern) hints.push({ aliases: ['pattern'], value: item.pattern });
  return hints;
}

export function filterVariantsByCatalogHints(
  variants: ShopifyVariantIdentity[],
  item: CatalogItemIdentity,
): { variants: ShopifyVariantIdentity[]; selector: Record<string, string[]> } {
  const selector: Record<string, string[]> = {};
  const hints = optionAliases(item);
  if (hints.length === 0) return { variants, selector };

  for (const hint of hints) {
    const matchingNames = new Set<string>();
    for (const variant of variants) {
      for (const option of variant.options) {
        if (
          hint.aliases.includes(option.name.toLowerCase()) &&
          option.value.localeCompare(hint.value, undefined, { sensitivity: 'accent' }) === 0
        ) {
          matchingNames.add(option.name);
        }
      }
    }
    if (matchingNames.size === 1) selector[[...matchingNames][0]!] = [hint.value];
  }

  const entries = Object.entries(selector);
  if (entries.length === 0) return { variants, selector };
  return {
    variants: variants.filter((variant) =>
      entries.every(([name, values]) =>
        variant.options.some(
          (option) =>
            option.name === name &&
            values.some(
              (value) => option.value.localeCompare(value, undefined, { sensitivity: 'accent' }) === 0,
            ),
        ),
      ),
    ),
    selector,
  };
}

export function catalogMapped(
  variants: ShopifyVariantIdentity[],
  source: NonNullable<CatalogResolution['source']>,
  confidence: number,
  evidence: Record<string, unknown>,
): CatalogResolution {
  return {
    state: 'MAPPED',
    variantIds: uniqueById(variants).map((variant) => variant.id),
    source,
    confidence,
    evidence: { resolverVersion: RESOLVER_VERSION, ...evidence },
  };
}

export function catalogAmbiguous(evidence: Record<string, unknown>): CatalogResolution {
  return {
    state: 'AMBIGUOUS',
    variantIds: [],
    source: null,
    confidence: 0,
    evidence: { resolverVersion: RESOLVER_VERSION, ...evidence },
  };
}

export function resolveCatalogItem(
  item: CatalogItemIdentity,
  dataset: MappingDataset,
): CatalogResolution {
  const index = buildIndex(dataset);

  if (item.retailerId) {
    const candidates = resolveVariantToken(item.retailerId, index);
    if (candidates.length === 1) {
      return catalogMapped(candidates, 'RETAILER_ID_SKU', 1, {
        matchedBy: 'retailer_id',
        retailerId: item.retailerId,
      });
    }
    if (candidates.length > 1) {
      return catalogAmbiguous({
        matchedBy: 'retailer_id',
        retailerId: item.retailerId,
        reason: 'identifier_not_unique',
        candidateVariantIds: candidates.map((variant) => variant.id),
      });
    }
  }

  if (item.url) {
    const parsed = parseStoreUrl(item.url, index);
    if (parsed.kind === 'PRODUCT') {
      const productVariants = index.variantsByHandle.get(parsed.handle) ?? [];
      if (parsed.variantToken) {
        const variantCandidates = resolveVariantToken(parsed.variantToken, index).filter((variant) =>
          productVariants.some((productVariant) => productVariant.id === variant.id),
        );
        if (variantCandidates.length === 1) {
          return catalogMapped(variantCandidates, 'URL', 1, {
            matchedBy: 'product_url_variant',
            landingUrl: item.url,
            variantToken: parsed.variantToken,
          });
        }
        if (variantCandidates.length > 1) {
          return catalogAmbiguous({
            matchedBy: 'product_url_variant',
            landingUrl: item.url,
            reason: 'variant_not_unique',
          });
        }
      }

      if (productVariants.length > 0) {
        const narrowed = filterVariantsByCatalogHints(productVariants, item);
        if (narrowed.variants.length === 1) {
          return catalogMapped(narrowed.variants, 'URL', 0.99, {
            matchedBy: 'product_url_options',
            landingUrl: item.url,
            optionSelector: narrowed.selector,
          });
        }
        if (narrowed.variants.length > 1 && Object.keys(narrowed.selector).length > 0) {
          return catalogMapped(narrowed.variants, 'URL', 0.95, {
            matchedBy: 'product_url_partial_options',
            landingUrl: item.url,
            optionSelector: narrowed.selector,
          });
        }
        if (productVariants.length === 1) {
          return catalogMapped(productVariants, 'URL', 0.95, {
            matchedBy: 'single_variant_product_url',
            landingUrl: item.url,
          });
        }
      }
    }
  }

  for (const [field, token] of [
    ['retailer_product_group_id', item.retailerProductGroupId],
    ['parent_product_id', item.parentProductId],
  ] as const) {
    if (!token) continue;
    const productVariants = resolveProductToken(token, index);
    if (productVariants.length === 0) continue;
    const narrowed = filterVariantsByCatalogHints(productVariants, item);
    if (narrowed.variants.length === 1) {
      return catalogMapped(narrowed.variants, 'PRODUCT_GROUP', 0.95, {
        matchedBy: field,
        providerProductGroupId: token,
        optionSelector: narrowed.selector,
      });
    }
    if (narrowed.variants.length > 1 && Object.keys(narrowed.selector).length > 0) {
      return catalogMapped(narrowed.variants, 'PRODUCT_GROUP', 0.9, {
        matchedBy: field,
        providerProductGroupId: token,
        optionSelector: narrowed.selector,
      });
    }
    if (productVariants.length === 1) {
      return catalogMapped(productVariants, 'PRODUCT_GROUP', 0.9, {
        matchedBy: field,
        providerProductGroupId: token,
      });
    }
    return catalogAmbiguous({
      matchedBy: field,
      providerProductGroupId: token,
      reason: 'product_group_contains_multiple_variants_without_option_evidence',
    });
  }

  return {
    state: 'UNMAPPED',
    variantIds: [],
    source: null,
    confidence: 0,
    evidence: { resolverVersion: RESOLVER_VERSION, reason: 'no_deterministic_catalog_match' },
  };
}
