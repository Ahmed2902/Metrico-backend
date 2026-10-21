import type { WindsorMetaDestinationRow } from '../../generated/prisma/client.js';

// Adapt flat destination rows in memory. Metrico never imports or persists reports.
export function destinationFacts(rows: WindsorMetaDestinationRow[]) {
  return rows.map((row) => {
    const metrics: Record<string, unknown> = {
      account_id: row.accountId.replace(/^act_/, ''),
      account_name: row.accountName,
      account_currency: row.currency,
      campaign_id: row.campaignId,
      campaign_name: row.campaignName,
      adset_id: row.adsetId,
      adset_name: row.adsetName,
      ad_id: row.adId,
      ad_name: row.adName,
      url_tags: row.urlTags,
      spend: row.spend?.toFixed() ?? null,
      impressions: row.impressions?.toFixed() ?? null,
      clicks: row.clicks?.toFixed() ?? null,
    };
    if (row.purchases !== null)
      metrics.actions = [
        { action_type: 'offsite_conversion.fb_pixel_purchase', value: row.purchases.toFixed() },
      ];
    if (row.purchaseValue !== null)
      metrics.action_values = [
        {
          action_type: 'offsite_conversion.fb_pixel_purchase',
          value: row.purchaseValue.toFixed(),
        },
      ];
    return {
      level: 'ad',
      entityId: row.adId,
      reportDate: row.reportDate,
      currency: row.currency,
      metrics,
    };
  });
}
