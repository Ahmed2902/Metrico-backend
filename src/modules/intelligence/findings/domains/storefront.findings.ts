import type { FindingRuleDescriptor } from '../finding.types.js';

/** What the Metrico Pixel observed in the storefront funnel, by day and by source. */
export const storefrontFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'storefront_checkout_dropoff_spike', area: 'CUSTOMERS', domain: 'storefront', description: 'The last three days lose clearly more started checkouts than the two weeks before them.', nextCheck: 'Check checkout, payment methods and shipping options for something that changed, then review again after the next daily sync.' },
  { ruleId: 'storefront_source_sessions_no_purchases', area: 'CUSTOMERS', domain: 'storefront', description: 'A traffic source brings many sessions and not one linked purchase while the store’s other sources do convert.', nextCheck: 'Check where this traffic lands and whether the offer matches it, then review again after the next daily sync.' },
];
