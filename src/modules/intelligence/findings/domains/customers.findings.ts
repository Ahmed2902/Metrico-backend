import type { FindingRuleDescriptor } from '../finding.types.js';

/** Shopper behaviour and repeat-customer rules. */
export const customerFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'cart_abandonment_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'More carts are abandoned than in the comparison period.', nextCheck: 'Check the cart and shipping steps, then review again after the next daily sync.' },
  { ruleId: 'checkout_abandonment_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'More started checkouts are abandoned than in the comparison period.', nextCheck: 'Check the checkout steps, then review again after the next daily sync.' },
  { ruleId: 'view_to_cart_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'Fewer product viewers add to cart than in the comparison period.', nextCheck: 'Check product pages and prices, then review again after the next daily sync.' },
  { ruleId: 'storefront_conversion_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'Store conversion fell versus the comparison period.', nextCheck: 'Check the largest funnel drop, then review again after the next daily sync.' },
  { ruleId: 'landing_page_quality_deterioration', area: 'CUSTOMERS', domain: 'pixel', description: 'A landing page converts worse than in the comparison period.', nextCheck: 'Check the landing page and its traffic, then review again after the next daily sync.' },
  { ruleId: 'returning_customer_deterioration', area: 'CUSTOMERS', domain: 'commerce', description: 'The returning-customer share of orders fell.', nextCheck: 'Check repeat purchase drivers, then review again after the next daily sync.' },
  { ruleId: 'customers_repeat_rate_dropping', area: 'CUSTOMERS', domain: 'customers', description: 'The share of customers who order again fell versus the previous period.', nextCheck: 'Check what changed for returning customers, then review again after the next daily sync.' },
  { ruleId: 'customers_channel_ltv_better', area: 'CUSTOMERS', domain: 'customers', description: 'Customers whose first order came from one channel have spent much more than the rest.', nextCheck: 'Check how many customers that channel brings and what it costs, then review again after the next daily sync.' },
  { ruleId: 'customers_product_ltv_better', area: 'CUSTOMERS', domain: 'customers', description: 'Customers whose first order included one product have spent much more than the rest.', nextCheck: 'Check whether that product can lead your ads and offers, then review again after the next daily sync.' },
  { ruleId: 'customers_cohort_retaining_worse', area: 'CUSTOMERS', domain: 'customers', description: 'The newest group of first-time customers orders again less often than the three groups before it.', nextCheck: 'Compare how this group was acquired with earlier groups, then review again after the next daily sync.' },
];
