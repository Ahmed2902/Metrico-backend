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
];
