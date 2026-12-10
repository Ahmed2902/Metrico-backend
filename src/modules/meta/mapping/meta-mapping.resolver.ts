import type { AdResolution, MappingGranularity } from './meta-mapping.types.js';
export { resolveCatalogItem } from './resolver/resolver-catalog.js';
export { resolveAd } from './resolver/resolver-ad.js';

export function deriveScopeFromMappings(
  mappings: Array<{
    productId: string;
    variantId: string | null;
    granularity: MappingGranularity;
  }>,
): AdResolution['scope'] {
  if (mappings.length === 0) return 'UNKNOWN';
  const products = new Set(mappings.map((mapping) => mapping.productId));
  if (products.size > 1) return 'MULTI_PRODUCT';
  if (mappings.some((mapping) => mapping.granularity === 'PRODUCT_OPTION')) return 'PRODUCT_OPTION';
  if (mappings.length === 1 && mappings[0]!.granularity === 'VARIANT' && mappings[0]!.variantId) {
    return 'VARIANT';
  }
  return 'PRODUCT';
}
