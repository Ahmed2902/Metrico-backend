/**
 * Product × Ads spend reconciliation (AHM-191, 06.2). Pure.
 *
 * Every unit of selected-account ad spend lands in exactly one of two places:
 *
 *  - MAPPED: the ad has one product behind it (exact mapping). That spend is charged to that product.
 *  - UNMAPPED: everything else, shown by reason and never spread across products:
 *      SHARED     the ad promotes several products or a collection, so no single product owns the spend;
 *      AMBIGUOUS  the ad has mappings but none is confident enough, or they disagree;
 *      NO_MAPPING the ad has no product mapping at all (or the spend is not reported at ad level).
 *
 * Mapped plus unmapped always equals total spend. When the evidence does not add up (more classified spend than the
 * account total, which a late provider correction can cause) `reconciles` is false and the unmapped parts are not
 * trusted, instead of being clamped into a total that looks right.
 */

export type MappingMethod = 'DIRECT_AD' | 'CATALOG' | 'MANUAL';

export const MAPPING_METHOD_LABELS: Record<MappingMethod, string> = {
  DIRECT_AD: 'Direct product ad (creative, landing page or URL names the product)',
  CATALOG: 'Catalog or product set',
  MANUAL: 'Confirmed by the merchant',
};

const CATALOG_SOURCES = new Set(['CATALOG_ITEM', 'PRODUCT_SET']);

/**
 * How a product mapping was made. A merchant's confirmation outranks how the mapping was first found, because the
 * merchant is the one who vouched for it.
 */
export function mappingMethod(source: string, merchantConfirmed: boolean): MappingMethod {
  if (merchantConfirmed || source === 'MANUAL') return 'MANUAL';
  if (CATALOG_SOURCES.has(source)) return 'CATALOG';
  return 'DIRECT_AD';
}

export interface SpendReconciliationInput {
  /** Spend of every selected, same-currency account. Null when any account has no data (the total is not known). */
  totalSpend: number | null;
  exactSpend: number;
  sharedSpend: number;
  ambiguousSpend: number;
}

export interface SpendReconciliation {
  state: 'KNOWN' | 'UNKNOWN';
  totalSpend: number | null;
  mapped: { label: 'Mapped'; spend: number | null; share: number | null };
  unmapped: {
    label: 'Unmapped';
    spend: number | null;
    share: number | null;
    byReason: { shared: number | null; ambiguous: number | null; noMapping: number | null };
  };
  /** True when mapped + unmapped = total. False means the inputs disagree and the split is not shown. */
  reconciles: boolean;
}

const EPSILON = 0.005;
const round2 = (value: number) => Math.round(value * 100) / 100;

export function reconcileSpend(input: SpendReconciliationInput): SpendReconciliation {
  const unknown = (): SpendReconciliation => ({
    state: 'UNKNOWN',
    totalSpend: null,
    mapped: { label: 'Mapped', spend: null, share: null },
    unmapped: { label: 'Unmapped', spend: null, share: null, byReason: { shared: null, ambiguous: null, noMapping: null } },
    reconciles: false,
  });
  if (input.totalSpend === null) return unknown();

  const total = round2(input.totalSpend);
  const exact = round2(input.exactSpend);
  const shared = round2(input.sharedSpend);
  const ambiguous = round2(input.ambiguousSpend);
  const noMapping = round2(total - exact - shared - ambiguous);
  if (noMapping < -EPSILON) {
    // More classified spend than the total: the two reads are out of step. Say so; do not hide it.
    return { ...unknown(), totalSpend: total };
  }
  const remainder = Math.max(0, noMapping);
  const unmapped = round2(shared + ambiguous + remainder);
  const share = (value: number) => (total > 0 ? Math.round((value / total) * 10_000) / 10_000 : null);
  return {
    state: 'KNOWN',
    totalSpend: total,
    mapped: { label: 'Mapped', spend: exact, share: share(exact) },
    unmapped: { label: 'Unmapped', spend: unmapped, share: share(unmapped), byReason: { shared, ambiguous, noMapping: remainder } },
    reconciles: Math.abs(exact + unmapped - total) <= EPSILON,
  };
}

export interface MethodSpendInput {
  /** The exact ads of one product and the mapping rows behind them. */
  exactAdIds: ReadonlySet<string>;
  mappings: ReadonlyArray<{ adId: string; source: string; merchantConfirmed: boolean }>;
  /** Spend per ad for the period, already limited to the store currency. */
  adSpend: ReadonlyArray<{ adId: string; spend: number }>;
}

/**
 * Spend of a product's exact ads split by how each ad was mapped. An ad with several mappings counts once, under the
 * strongest method (manual, then catalog, then direct ad), so the methods add up to the product's mapped spend.
 */
export function mappedSpendByMethod(input: MethodSpendInput): Array<{ method: MappingMethod; label: string; spend: number; ads: number }> {
  const rank: Record<MappingMethod, number> = { MANUAL: 0, CATALOG: 1, DIRECT_AD: 2 };
  const methodOfAd = new Map<string, MappingMethod>();
  for (const mapping of input.mappings) {
    if (!input.exactAdIds.has(mapping.adId)) continue;
    const method = mappingMethod(mapping.source, mapping.merchantConfirmed);
    const current = methodOfAd.get(mapping.adId);
    if (!current || rank[method] < rank[current]) methodOfAd.set(mapping.adId, method);
  }
  const spendOfAd = new Map<string, number>();
  for (const row of input.adSpend) spendOfAd.set(row.adId, (spendOfAd.get(row.adId) ?? 0) + row.spend);

  const byMethod = new Map<MappingMethod, { spend: number; ads: number }>();
  for (const [adId, method] of methodOfAd) {
    const entry = byMethod.get(method) ?? { spend: 0, ads: 0 };
    entry.spend += spendOfAd.get(adId) ?? 0;
    entry.ads += 1;
    byMethod.set(method, entry);
  }
  return [...byMethod.entries()]
    .sort(([a], [b]) => rank[a] - rank[b])
    .map(([method, entry]) => ({ method, label: MAPPING_METHOD_LABELS[method], spend: round2(entry.spend), ads: entry.ads }));
}
