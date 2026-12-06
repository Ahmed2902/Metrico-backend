import type { FindingRuleDescriptor } from '../finding.types.js';

/** Product, inventory and product-level ad economics rules. */
export const productFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'underexposed_commerce_winner', area: 'PRODUCTS', domain: 'commerce', description: 'A product sells well but gets little paid exposure.', nextCheck: 'Review again after a controlled paid-traffic test has run.' },
  { ruleId: 'paid_commerce_exposure_mismatch', area: 'PRODUCTS', domain: 'commerce', description: 'A product gets a lot of paid exposure but little commerce result.', nextCheck: 'Check traffic fit, offer and landing page, then review again after the next daily sync.' },
  { ruleId: 'provider_roas_margin_trap', area: 'PRODUCTS', domain: 'commerce', description: 'Provider ROAS looks strong but contribution after ads is at or below zero.', nextCheck: 'Check the product cost and mapped ad spend, then review again after the next daily sync.' },
  { ruleId: 'inventory_spend_conflict', area: 'PRODUCTS', domain: 'commerce', description: 'A product is being pushed with paid spend while stock may not cover the lead time.', nextCheck: 'Confirm stock and replenishment, then review again after the next inventory sync.' },
  { ruleId: 'shared_exposure_inventory_conflict', area: 'PRODUCTS', domain: 'commerce', description: 'Shared paid exposure includes a product at stock risk.', nextCheck: 'Confirm stock for the affected products, then review again after the next inventory sync.' },
  { ruleId: 'inventory_runway_risk', area: 'PRODUCTS', domain: 'commerce', description: 'Stock cover for a product is shorter than the restock lead time.', nextCheck: 'Confirm stock and replenishment, then review again after the next inventory sync.' },
  { ruleId: 'product_conversion_deterioration', area: 'PRODUCTS', domain: 'commerce', description: 'A product page converts worse than in the comparison period.', nextCheck: 'Check the product page, then review again after the next daily sync.' },
  { ruleId: 'high_traffic_low_conversion_product', area: 'PRODUCTS', domain: 'commerce', description: 'A product draws many visits but converts rarely.', nextCheck: 'Check the product page and offer, then review again after the next daily sync.' },
  { ruleId: 'unified_inventory_paid_spend_conflict', area: 'PRODUCTS', domain: 'commerce', description: 'Unified read: paid spend on a product with low stock cover.', nextCheck: 'Confirm stock, then review again after the next inventory sync.' },
  { ruleId: 'unified_inventory_overstock_weak_demand', area: 'PRODUCTS', domain: 'commerce', description: 'Unified read: a product holds a lot of stock with weak demand.', nextCheck: 'Review demand again after the next daily sync.' },
  { ruleId: 'unified_product_paid_demand_negative_contribution', area: 'PRODUCTS', domain: 'commerce', description: 'Unified read: paid demand for a product leaves negative contribution.', nextCheck: 'Check product cost and mapped spend, then review again after the next daily sync.' },
  { ruleId: 'unified_profitable_product_low_paid_support', area: 'PRODUCTS', domain: 'commerce', description: 'Unified read: a profitable product gets little paid support.', nextCheck: 'Review again after a controlled paid-traffic test has run.' },
  { ruleId: 'unified_paid_product_weak_view_to_cart', area: 'PRODUCTS', domain: 'commerce', description: 'Unified read: a paid product has weak view-to-cart behaviour.', nextCheck: 'Check the product page, then review again after the next daily sync.' },
];
