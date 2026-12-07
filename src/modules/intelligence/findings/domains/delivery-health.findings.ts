import type { FindingRuleDescriptor } from '../finding.types.js';

/** Whether purchase signals reach the ad platforms. Courier delivery keeps the DELIVERY area; this is tracking data quality. */
export const deliveryHealthFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'delivery_platform_no_purchases', area: 'DATA_QUALITY', domain: 'delivery-health', description: 'An ad platform that is sending live acknowledged none of the store’s purchases.', nextCheck: 'Check the platform connection and the destination’s delivery status, then review again after the next daily sync.' },
  { ruleId: 'delivery_purchase_events_dropped', area: 'DATA_QUALITY', domain: 'delivery-health', description: 'Far fewer purchases reached an ad platform than in the previous period, while the store’s orders held up.', nextCheck: 'Check for failed or paused delivery and permission changes, then review again after the next daily sync.' },
  { ruleId: 'delivery_failure_rate_rising', area: 'DATA_QUALITY', domain: 'delivery-health', description: 'The share of purchases that failed to reach an ad platform is high and rising.', nextCheck: 'Look at the failure reason and the platform connection, then review again after the next daily sync.' },
  { ruleId: 'delivery_shopify_gap_large', area: 'DATA_QUALITY', domain: 'delivery-health', description: 'A large share of Shopify orders failed to reach an ad platform or were never queued for it.', nextCheck: 'Check permission, setup and the platform connection, then review again after the next daily sync.' },
  { ruleId: 'delivery_events_late', area: 'DATA_QUALITY', domain: 'delivery-health', description: 'Many purchases reached an ad platform more than 24 hours after the order.', nextCheck: 'Check for a delivery backlog or repeated retries, then review again after the next daily sync.' },
];
