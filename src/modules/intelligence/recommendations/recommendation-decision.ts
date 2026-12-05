import type {
  RecommendationDecisionMetadata,
  RecommendationDraft,
} from '../intelligence.types.js';

export function recommendationDecision(
  recommendation: RecommendationDraft,
): RecommendationDecisionMetadata {
  let decisionAction: RecommendationDecisionMetadata['decisionAction'];
  let decisionMessage = recommendation.suggestedAction;

  switch (recommendation.ruleId) {
    case 'campaign_efficiency_deterioration':
    case 'adset_efficiency_deterioration':
    case 'ad_efficiency_deterioration':
      decisionAction = recommendation.severity === 'HIGH' ? 'REDUCE' : 'HOLD';
      decisionMessage =
        recommendation.severity === 'HIGH'
          ? 'Reduce or cap further spend while you investigate the efficiency deterioration.'
          : 'Hold the current budget and investigate the efficiency deterioration before scaling further.';
      break;
    case 'creative_fatigue_symptoms':
      decisionAction = 'TEST';
      decisionMessage =
        'Prepare and test a replacement creative before the current fatigue symptoms worsen.';
      break;
    case 'video_retention_deterioration':
      decisionAction = 'TEST';
      decisionMessage =
        'Prepare and test a replacement creative before the current retention deterioration worsens.';
      break;
    case 'underexposed_commerce_winner':
      decisionAction = 'TEST';
      decisionMessage =
        'Run a controlled paid-traffic test; do not treat this signal as an automatic budget increase.';
      break;
    case 'paid_commerce_exposure_mismatch':
      decisionAction = 'INVESTIGATE';
      decisionMessage =
        'Investigate traffic fit, product offer and landing experience before increasing exposure.';
      break;
    case 'provider_roas_margin_trap':
      decisionAction = 'REDUCE';
      decisionMessage =
        'Reduce further scaling pressure and review product economics before trusting provider ROAS as a growth signal.';
      break;
    case 'inventory_spend_conflict':
    case 'shared_exposure_inventory_conflict':
      decisionAction = 'HOLD';
      decisionMessage =
        'Hold aggressive paid scaling until replenishment or inventory protection is confirmed.';
      break;
    case 'inventory_runway_risk':
      decisionAction = 'HOLD';
      decisionMessage =
        'Hold aggressive demand growth until replenishment or inventory protection is confirmed.';
      break;
    case 'cart_abandonment_deterioration':
    case 'checkout_abandonment_deterioration':
    case 'view_to_cart_deterioration':
    case 'storefront_conversion_deterioration':
    case 'product_conversion_deterioration':
    case 'high_traffic_low_conversion_product':
    case 'landing_page_quality_deterioration':
    case 'refund_rate_deterioration':
    case 'discount_dependency_deterioration':
    case 'returning_customer_deterioration':
    case 'mapping_coverage_degraded':
      decisionAction = 'INVESTIGATE';
      break;
    default:
      decisionAction = 'INVESTIGATE';
      break;
  }

  return {
    decisionAction,
    decisionConfidence: recommendation.evidenceQuality,
    decisionBasis: 'DETERMINISTIC_RULE',
    decisionMessage,
  };
}
