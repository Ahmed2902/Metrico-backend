import type { FindingRuleDescriptor } from '../finding.types.js';

/** Shopper behaviour and repeat-customer rules. */
export const customerFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'cart_abandonment_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'More carts are abandoned than in the comparison period.', nextCheck: 'Check the cart and shipping steps, then review again after the next daily sync.' },
  { ruleId: 'checkout_abandonment_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'More started checkouts are abandoned than in the comparison period.', nextCheck: 'Check the checkout steps, then review again after the next daily sync.' },
  { ruleId: 'view_to_cart_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'Fewer product viewers add to cart than in the comparison period.', nextCheck: 'Check product pages and prices, then review again after the next daily sync.' },
  { ruleId: 'storefront_conversion_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'Store conversion fell versus the comparison period.', nextCheck: 'Check the largest funnel drop, then review again after the next daily sync.' },
  { ruleId: 'landing_page_quality_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'A landing page converts worse than in the comparison period.', nextCheck: 'Check the landing page and its traffic, then review again after the next daily sync.' },
  { ruleId: 'returning_customer_deterioration', area: 'CUSTOMERS', domain: 'commerce', description: 'The returning-customer share of orders fell.', nextCheck: 'Check repeat purchase drivers, then review again after the next daily sync.' },
];
