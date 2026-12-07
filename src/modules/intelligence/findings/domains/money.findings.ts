import type { FindingRuleDescriptor } from '../finding.types.js';

/** Rules about order value leaking away. Cost and profit rules arrive with the money projects. */
export const moneyFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'refund_rate_deterioration', area: 'MONEY', domain: 'commerce', description: 'The refund rate rose versus the comparison period.', nextCheck: 'Check refunds by product and reason, then review again after the next daily sync.' },
  { ruleId: 'discount_dependency_deterioration', area: 'MONEY', domain: 'commerce', description: 'A growing share of order value depends on discounts.', nextCheck: 'Check discount use by campaign and code, then review again after the next daily sync.' },
];
