import type { FindingRuleDescriptor } from '../finding.types.js';

/** Rules about order value leaking away, and the profit rules that read the Money in & out statement (AHM-185). */
export const moneyFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'refund_rate_deterioration', area: 'MONEY', domain: 'commerce', description: 'The refund rate rose versus the comparison period.', nextCheck: 'Check refunds by product and reason, then review again after the next daily sync.' },
  { ruleId: 'discount_dependency_deterioration', area: 'MONEY', domain: 'commerce', description: 'A growing share of order value depends on discounts.', nextCheck: 'Check discount use by campaign and code, then review again after the next daily sync.' },
  { ruleId: 'money_margin_below_target', area: 'MONEY', domain: 'business-performance', description: 'Net margin (net profit over net revenue plus shipping charged) is below the target margin the merchant set.', nextCheck: 'Open Money and look at which cost line moved most, then review again after the next daily sync.' },
  { ruleId: 'money_shipping_loss_rising', area: 'MONEY', domain: 'business-performance', description: 'Shipping costs the merchant more than customers pay for it, and the loss grew versus the previous period.', nextCheck: 'Compare shipping charged with shipping cost by region, then review again after the next daily sync.' },
  { ruleId: 'money_payment_fees_unknown', area: 'MONEY', domain: 'business-performance', description: 'Payment fees could not be worked out for a share of orders, so profit is unknown.', nextCheck: 'Add a fee rule for each payment gateway in your orders, then review again after the next daily sync.' },
  { ruleId: 'money_cost_coverage_low', area: 'MONEY', domain: 'business-performance', description: 'Too few sold lines have a product cost to show profit.', nextCheck: 'Add costs for your best-selling products, then review again after the next daily sync.' },
  { ruleId: 'money_cost_outgrowing_revenue', area: 'MONEY', domain: 'business-performance', description: 'A cost line (product cost, shipping, payment fees or ad spend) grew much faster than net revenue.', nextCheck: 'Check what changed in that cost line, then review again after the next daily sync.' },
];
