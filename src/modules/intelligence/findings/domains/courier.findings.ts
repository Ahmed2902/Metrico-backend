import type { FindingRuleDescriptor } from '../finding.types.js';

/** What the courier does with the parcels: which products come back refused (AHM-266). Courier stores only. */
export const courierFindingRules: FindingRuleDescriptor[] = [
  {
    ruleId: 'delivery_product_refusal_loss',
    area: 'DELIVERY',
    domain: 'shipments',
    description: 'A product is refused at the door far more often than the store average, and the courier fees on those parcels are lost.',
    nextCheck: 'Confirm orders for this product by phone before they ship; the rate is read again on the next daily run.',
    requiresCourier: true,
  },
  {
    ruleId: 'courier_fee_overcharge',
    area: 'DELIVERY',
    domain: 'costs',
    description: 'The courier charged more than the merchant’s expected delivery, return or cash-on-delivery fees, or billed a return twice.',
    nextCheck: 'Review the flagged parcels and dispute them with the courier; the fees are compared again on the next daily run.',
    requiresCourier: true,
  },
  {
    ruleId: 'delivery_refusals_spike',
    area: 'DELIVERY',
    domain: 'shipments',
    description: 'More than twice the usual number of parcels were refused at the door today.',
    nextCheck: 'Look again tomorrow, and check whether the refusals share a product, a city or a campaign.',
    requiresCourier: true,
  },
  {
    ruleId: 'guardrail_refusal_rate_crossed',
    area: 'DELIVERY',
    domain: 'business-performance',
    description: 'The refusal rate is over the limit the merchant set.',
    nextCheck: 'Check the refusal rate again in a week, once this week’s parcels have a final outcome.',
    requiresCourier: true,
  },
  {
    ruleId: 'delivery_wrong_address_rising',
    area: 'DELIVERY',
    domain: 'shipments',
    description: 'A growing share of returned parcels comes back because of a wrong or incomplete address.',
    nextCheck: 'Tighten the address fields at checkout, then compare the share again after a month of deliveries.',
    requiresCourier: true,
  },
  {
    ruleId: 'delivery_area_returns_high',
    area: 'DELIVERY',
    domain: 'shipments',
    description: 'One city or district sends back far more parcels than the store average.',
    nextCheck: 'Confirm orders to this area before they ship; the rate is read again on the next daily run.',
    requiresCourier: true,
  },
];
