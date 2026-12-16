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
  stride_get_tracking: 'metrico_get_tracking',
  stride_get_event_delivery: 'metrico_get_event_delivery',
<<<<<<< HEAD
  stride_get_lost_stuck: 'metrico_get_lost_stuck',
<<<<<<< HEAD
  stride_get_right_now: 'metrico_get_right_now',
  stride_get_returns: 'metrico_get_returns',
=======
=======
>>>>>>> claude/awesome-lamport-2coeho-lost-stuck
>>>>>>> claude/awesome-lamport-2coeho-delivery-boards
  stride_get_money_summary: 'metrico_get_money_summary',
  stride_get_top_creatives: 'metrico_get_top_creatives',
  stride_get_creative_analysis: 'metrico_get_creative_analysis',
  stride_get_inventory: 'metrico_get_inventory',
  stride_get_customers: 'metrico_get_customers',
  stride_get_ads: 'metrico_get_ads',
  stride_get_finding: 'metrico_get_finding',
  stride_list_findings: 'metrico_list_findings',
  stride_get_cost_coverage: 'metrico_get_cost_coverage',
  stride_get_cost_breakdown: 'metrico_get_cost_breakdown',
  stride_get_brain_context: 'metrico_get_brain_context',
};

/**
 * Tools that overlapped another and are kept only so an old client still gets an answer. Not listed. The store context
 * is part of `metrico_get_context` and `metrico_start_here`.
 */
export const UNLISTED_LEGACY_TOOLS: ReadonlySet<string> = new Set(['metrico_get_store_context', 'metrico_get_inventory_health']);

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
  'stride://brain/context': 'metrico://brain/context',
  'stride://brain/findings': 'metrico://brain/findings',
};

export function canonicalResourceUri(uri: string): string {
  return DEPRECATED_RESOURCE_ALIASES[uri] ?? uri;
}
