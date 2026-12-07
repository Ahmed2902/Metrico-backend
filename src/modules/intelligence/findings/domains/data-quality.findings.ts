import type { FindingRuleDescriptor } from '../finding.types.js';

/** Rules that say the numbers behind other advice are incomplete. */
export const dataQualityFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'mapping_coverage_degraded', area: 'DATA_QUALITY', domain: 'commerce', description: 'Too little Meta spend is mapped to products, so product comparisons are incomplete.', nextCheck: 'Map more campaigns to products, then review again after the next daily sync.' },
  { ruleId: 'provider_first_party_purchase_gap', area: 'DATA_QUALITY', domain: 'pixel', description: 'Provider-reported purchases and Metrico Pixel purchases disagree widely.', nextCheck: 'Check pixel coverage and attribution settings, then review again after the next daily sync.' },
];
