import type { RecommendationAttributionPrecision, RecommendationDraft } from '../intelligence.types.js';
import type { EvidenceItem, EvidenceUnit, ValueState } from './finding.types.js';

const MAX_ITEMS = 60;
const MAX_DEPTH = 3;
const MAX_TEXT = 120;
const SKIP_KEYS = new Set(['source', 'currency', 'interpretation']);

export const PRECISION_SOURCE_LABELS: Record<RecommendationAttributionPrecision, string> = {
  META_PROVIDER: 'Meta (provider-reported)',
  PROVIDER_REPORTED: 'Ad platform (provider-reported)',
  EXACT_PRODUCT: 'Shopify product sales with mapped ad spend',
  SHARED_MULTI_PRODUCT: 'Ad spend shared across products (not split)',
  COLLECTION: 'Collection-level ad spend',
  STORE: 'Store-level totals',
  FIRST_PARTY_OBSERVED: 'Metrico Pixel (observed)',
  SHOPIFY_COMMERCE: 'Shopify orders',
  UNKNOWN: 'Source not known',
};

const WORDS: Record<string, string> = { roas: 'ROAS', cpa: 'CPA', ctr: 'CTR', cpc: 'CPC', cpm: 'CPM', ad: 'Ad', ads: 'Ads', id: 'ID', url: 'URL' };
const CURRENCY_LEAVES = new Set([
  'spend', 'revenue', 'netRevenue', 'purchaseValue', 'cpa', 'cpc', 'cpm', 'orderValue', 'refunds', 'discounts',
  'contributionBeforeAds', 'contributionAfterAds', 'netProfit', 'revenueBase', 'shippingLoss', 'previousShippingLoss', 'shippingCharged', 'shippingCost', 'knownFeeCost', 'knownProductCost', 'cost', 'previousCost', 'previousNetRevenue', 'mappedMetaSpend', 'sharedAdSpend', 'mappedProviderValue', 'totalMetaSpend', 'revenuePerCustomer', 'baselineRevenuePerCustomer',
]);
const COUNT_LEAVES = new Set([
  'impressions', 'reach', 'clicks', 'purchases', 'units', 'orders', 'newOrders', 'returningOrders', 'unknownCustomerOrders',
  'sessions', 'lines', 'linesWithCost', 'feeLines', 'feeLinesKnown', 'productViewSessions', 'addToCartSessions', 'cartViewSessions', 'checkoutStartSessions', 'checkoutCompletedSessions',
  'linkedPurchaseSessions', 'checkoutStartSessions', 'baselineCheckoutStartSessions', 'storePurchaseSessions', 'accepted', 'failed', 'shopifyOrders', 'previousAccepted', 'previousShopifyOrders', 'failedOrders', 'notQueuedOrders', 'excludedOrders', 'late', 'finished', 'stockAvailable', 'plays', 'sourceRowCount', 'customers', 'previousCustomers', 'cohortMonth',
]);

function humanise(path: string): string {
  const words = path
    .split('.')
    .flatMap((part) => part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/))
    .filter(Boolean)
    .map((word) => WORDS[word.toLowerCase()] ?? word.toLowerCase());
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function unitFor(path: string, hasCurrency: boolean): EvidenceUnit {
  const parts = path.split('.');
  const leaf = parts[parts.length - 1]!;
  // Changes are relative (a fraction of the earlier value), whatever the metric is.
  if (parts.includes('changes') || /(Change|Delta)$/.test(leaf)) return 'RATIO';
  if (/(Rate|Share|Coverage|Confidence|Ratio|Quality)$/.test(leaf)) return 'RATIO';
  if (/days/i.test(leaf)) return 'DAYS';
  if (CURRENCY_LEAVES.has(leaf)) return hasCurrency ? 'CURRENCY' : 'NUMBER';
  if (COUNT_LEAVES.has(leaf) || /(Sessions|Count)$/.test(leaf)) return 'COUNT';
  return 'NUMBER';
}

/**
 * Turns a rule's free-form evidence into a flat, labelled list. A null or non-finite number becomes an
 * UNKNOWN item with a null value, never 0. Items that depend on partly covered inputs are PARTIAL.
 */
export function evidenceItems(draft: Pick<RecommendationDraft, 'evidence' | 'attributionPrecision' | 'limitations'>): EvidenceItem[] {
  const evidence = draft.evidence ?? {};
  const currency = typeof evidence.currency === 'string' && evidence.currency.length > 0;
  const source = PRECISION_SOURCE_LABELS[draft.attributionPrecision] ?? PRECISION_SOURCE_LABELS.UNKNOWN;
  const mappingPartial = draft.limitations.some((l) => l.code === 'MAPPING_COVERAGE_PARTIAL' || l.code === 'MAPPING_COVERAGE_VERY_LOW');
  const costCoverage = typeof evidence.costCoverage === 'number' ? evidence.costCoverage : null;
  const costPartial = costCoverage !== null && costCoverage < 1;

  const stateOf = (path: string): ValueState => {
    const leaf = path.split('.').pop()!;
    if (mappingPartial && /^mapped|^mapping/i.test(leaf) && !/Coverage|Confidence$/.test(leaf)) return 'PARTIAL';
    if (costPartial && /contribution|cost/i.test(leaf) && !/Coverage$/.test(leaf)) return 'PARTIAL';
    return 'KNOWN';
  };

  const items: EvidenceItem[] = [];
  const push = (key: string, value: EvidenceItem['value'], unit: EvidenceUnit, state: ValueState) => {
    if (items.length >= MAX_ITEMS) return;
    items.push({ key, label: humanise(key), value, unit, state, source });
  };

  const walk = (path: string, value: unknown, depth: number) => {
    if (value === undefined) return;
    if (value === null) return push(path, null, unitFor(path, currency), 'UNKNOWN');
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return push(path, null, unitFor(path, currency), 'UNKNOWN');
      return push(path, value, unitFor(path, currency), stateOf(path));
    }
    if (typeof value === 'string') return push(path, value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value, 'TEXT', 'KNOWN');
    if (typeof value === 'boolean') return push(path, value, 'TEXT', 'KNOWN');
    if (value instanceof Date) return push(path, value.toISOString(), 'DATE', 'KNOWN');
    if (Array.isArray(value)) return push(`${path}.count`, value.length, 'COUNT', 'KNOWN');
    if (typeof value === 'object') {
      if (depth >= MAX_DEPTH) return;
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (depth === 0 && SKIP_KEYS.has(key)) continue;
        walk(path ? `${path}.${key}` : key, child, depth + 1);
      }
    }
  };
  walk('', evidence, 0);
  return items;
}
