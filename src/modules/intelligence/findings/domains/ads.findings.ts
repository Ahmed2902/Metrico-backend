import type { FindingRuleDescriptor } from '../finding.types.js';

/** Paid-media rules: Meta efficiency, creative health and the provider-neutral unified entity signals. */
export const adsFindingRules: FindingRuleDescriptor[] = [
  { ruleId: 'campaign_efficiency_deterioration', area: 'ADS', domain: 'advertising', description: 'Spend rose while provider-reported efficiency fell for a campaign.', nextCheck: 'Compare delivery, audiences and creatives against the earlier period after the next daily sync.' },
  { ruleId: 'adset_efficiency_deterioration', area: 'ADS', domain: 'advertising', description: 'Spend rose while provider-reported efficiency fell for an ad set.', nextCheck: 'Compare audience and placement delivery against the earlier period after the next daily sync.' },
  { ruleId: 'ad_efficiency_deterioration', area: 'ADS', domain: 'advertising', description: 'Spend rose while provider-reported efficiency fell for an ad.', nextCheck: 'Compare the ad against its ad set after the next daily sync.' },
  { ruleId: 'creative_fatigue_symptoms', area: 'ADS', domain: 'advertising', description: 'Repeat exposure rose while click-through and efficiency fell for a creative.', nextCheck: 'Check frequency and click-through again after the next daily sync, or after a replacement has run.' },
  { ruleId: 'video_retention_deterioration', area: 'ADS', domain: 'advertising', description: 'Observed video viewers drop earlier or finish less often than in the comparison period.', nextCheck: 'Compare retention again once the replacement edit has enough plays.' },
  { ruleId: 'unified_campaign_*', area: 'ADS', domain: 'advertising', description: 'Provider-neutral campaign signals from the unified advertising read.', nextCheck: 'Check the campaign again after the next daily sync.' },
  { ruleId: 'unified_group_*', area: 'ADS', domain: 'advertising', description: 'Provider-neutral ad set and ad group signals from the unified advertising read.', nextCheck: 'Check the ad group again after the next daily sync.' },
  { ruleId: 'unified_ad_*', area: 'ADS', domain: 'advertising', description: 'Provider-neutral ad signals from the unified advertising read.', nextCheck: 'Check the ad again after the next daily sync.' },
  { ruleId: 'ads_roas_sustained_decline', area: 'ADS', domain: 'advertising', description: 'An ad channel reported a lower return on ad spend in each of the last four weeks.', nextCheck: 'Look at which campaigns and creatives lost efficiency, then review again after the next daily sync.' },
  { ruleId: 'ads_cost_per_purchase_sustained_rise', area: 'ADS', domain: 'advertising', description: 'An ad channel reported a higher cost per purchase in each of the last four weeks.', nextCheck: 'Check audience saturation, creative age and recent budget changes, then review again after the next daily sync.' },
];
