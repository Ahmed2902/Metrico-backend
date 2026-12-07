/**
 * Names that were renamed or retired in the catalogue cleanup (AHM-222, 10.1).
 *
 * Every tool is `metrico_*` and every resource is `metrico://`. The old `stride_*` / `stride://` names keep working for one
 * release so an AI client that saved a tool name does not break, but they are no longer listed: `tools/list` shows one name
 * per question. A call through an old name is answered by the new tool and says so.
 */
export const DEPRECATED_TOOL_ALIASES: Readonly<Record<string, string>> = {
  stride_get_context: 'metrico_get_context',
  stride_get_snapshot: 'metrico_get_snapshot',
  stride_search: 'metrico_search',
  stride_get_commerce: 'metrico_get_commerce',
  stride_get_paid_media: 'metrico_get_paid_media',
  stride_get_storefront: 'metrico_get_storefront',
  stride_get_attribution: 'metrico_get_attribution',
  stride_get_product_ads: 'metrico_get_product_ads',
  stride_get_delivery: 'metrico_get_delivery',
  stride_get_data_quality: 'metrico_get_data_quality',
  stride_get_recommendations: 'metrico_get_recommendations',
  stride_get_decision_settings: 'metrico_get_decision_settings',
  stride_get_report: 'metrico_get_report',
};

/**
 * Tools that overlapped another and are kept only so an old client still gets an answer. Not listed. The store context
 * is part of `metrico_get_context` and `metrico_start_here`.
 */
export const UNLISTED_LEGACY_TOOLS: ReadonlySet<string> = new Set(['metrico_get_store_context']);

export function canonicalToolName(name: string): string {
  return DEPRECATED_TOOL_ALIASES[name] ?? name;
}

export function deprecatedToolReplacement(name: string): string | null {
  return DEPRECATED_TOOL_ALIASES[name] ?? null;
}

export const DEPRECATED_RESOURCE_ALIASES: Readonly<Record<string, string>> = {
  'stride://knowledge/catalog': 'metrico://knowledge/catalog',
  'stride://store/context': 'metrico://store/context',
  'stride://store/snapshot': 'metrico://store/snapshot',
};

export function canonicalResourceUri(uri: string): string {
  return DEPRECATED_RESOURCE_ALIASES[uri] ?? uri;
}
