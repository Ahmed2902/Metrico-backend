import { AppError } from '../../../errors/app-error.js';
import {
  advertisingProjectionRepository,
  type AdvertisingProjectionRepository,
} from '../../advertising-store/index.js';
import type { MetaApiContext } from '../meta.types.js';
import { parseMetaRecord, toJsonSafe } from '../meta.utils.js';
import type { MetaApiService } from '../shared/meta-api.service.js';
import type { MetaAdsRepository } from './meta-ads.repository.js';
import {
  metaAdSchema,
  metaAdSetSchema,
  metaCampaignSchema,
  metaCreativeSchema,
} from './meta-ads.schema.js';

const PAGE_SIZE = '100';
const CAMPAIGN_FIELDS = [
  'id', 'name', 'status', 'configured_status', 'effective_status', 'objective', 'buying_type',
  'bid_strategy', 'daily_budget', 'lifetime_budget', 'budget_remaining', 'spend_cap', 'start_time',
  'stop_time', 'promoted_object', 'recommendations', 'issues_info', 'created_time', 'updated_time',
].join(',');
const ADSET_FIELDS = [
  'id', 'campaign_id', 'name', 'status', 'configured_status', 'effective_status', 'daily_budget',
  'lifetime_budget', 'budget_remaining', 'daily_spend_cap', 'lifetime_spend_cap', 'bid_strategy',
  'bid_amount', 'bid_constraints', 'billing_event', 'optimization_goal', 'destination_type',
  'is_dynamic_creative', 'targeting', 'promoted_object', 'attribution_spec', 'start_time', 'end_time',
  'learning_stage_info', 'recommendations', 'issues_info', 'created_time', 'updated_time',
].join(',');
const CREATIVE_FIELDS = [
  'id', 'name', 'title', 'body', 'call_to_action', 'call_to_action_type', 'image_url', 'thumbnail_url',
  'video_id', 'link_url', 'link_deep_link_url', 'object_url', 'object_story_id',
  'effective_object_story_id', 'effective_instagram_media_id', 'instagram_permalink_url',
  'object_story_spec', 'product_set_id', 'product_data', 'asset_feed_spec', 'degrees_of_freedom_spec',
  'template_url', 'template_url_spec', 'url_tags', 'created_time', 'updated_time',
].join(',');
const AD_FIELDS = [
  'id', 'campaign_id', 'adset_id', 'name', 'status', 'configured_status', 'effective_status',
  'conversion_domain', 'source_ad_id', 'creative{id}', 'placement', 'tracking_specs', 'conversion_specs',
  'recommendations', 'issues_info', 'adlabels', 'created_time', 'updated_time',
].join(',');

function optionalProviderDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AppError('Meta returned an invalid datetime', 502, 'META_BAD_RESPONSE');
  }
  return date;
}

export class MetaAdsService {
  constructor(
    private readonly repository: MetaAdsRepository,
    private readonly apiService: MetaApiService,
    private readonly canonicalProjection: AdvertisingProjectionRepository =
      advertisingProjectionRepository,
  ) {}

  async syncSelectedAccount(context: MetaApiContext, metaAccountId: string) {
    const account = await this.repository.findAccount(
      context.storeId,
      context.connectionId,
      metaAccountId,
    );
    if (!account) {
      throw new AppError(
        'Selected Meta ad account is missing from local configuration',
        409,
        'META_AD_ACCOUNT_NOT_CONFIGURED',
      );
    }

    // Capture the beginning of the provider observation window, not the end of persistence. If a
    // refresh straddles account-local midnight, the day that was still in progress when observation
    // began must remain ineligible for immutable creative finalization during this sync.
    const hierarchyObservedAt = new Date();

    // Fetch the full provider snapshot before mutating current state so a partial fetch can never
    // look like provider deletions.
    const [accountProfile, campaigns, adSets, creatives, ads] = await Promise.all([
      this.apiService.getAdAccount(context, metaAccountId),
      this.apiService.collectGraphPages(
        context,
        `/${metaAccountId}/campaigns`,
        { fields: CAMPAIGN_FIELDS, limit: PAGE_SIZE },
        (value) => parseMetaRecord(metaCampaignSchema, value, 'Meta campaign response was invalid'),
      ),
      this.apiService.collectGraphPages(
        context,
        `/${metaAccountId}/adsets`,
        { fields: ADSET_FIELDS, limit: PAGE_SIZE },
        (value) => parseMetaRecord(metaAdSetSchema, value, 'Meta ad set response was invalid'),
      ),
      this.apiService.collectGraphPages(
        context,
        `/${metaAccountId}/adcreatives`,
        { fields: CREATIVE_FIELDS, limit: PAGE_SIZE },
        (value) => parseMetaRecord(metaCreativeSchema, value, 'Meta creative response was invalid'),
      ),
      this.apiService.collectGraphPages(
        context,
        `/${metaAccountId}/ads`,
        { fields: AD_FIELDS, limit: PAGE_SIZE },
        (value) => parseMetaRecord(metaAdSchema, value, 'Meta ad response was invalid'),
      ),
    ]);

    const campaignIds = new Set(campaigns.map((campaign) => campaign.id));
    if (adSets.some((adSet) => !campaignIds.has(adSet.campaign_id))) {
      throw new AppError(
        'Meta ad set references a campaign outside the account snapshot',
        502,
        'META_HIERARCHY_INCONSISTENT',
      );
    }

    const adSetIds = new Set(adSets.map((adSet) => adSet.id));
    if (ads.some((ad) => !campaignIds.has(ad.campaign_id) || !adSetIds.has(ad.adset_id))) {
      throw new AppError(
        'Meta ad references a parent outside the account snapshot',
        502,
        'META_HIERARCHY_INCONSISTENT',
      );
    }

    await this.repository.updateAccountProfile(account.id, {
      name: accountProfile.name,
      status: accountProfile.accountStatus,
      currency: accountProfile.currency,
      timezoneName: accountProfile.timezoneName,
      timezoneId: accountProfile.timezoneId,
      timezoneOffsetHours: accountProfile.timezoneOffsetHoursUtc,
      amountSpentMinor: accountProfile.amountSpentMinor,
      balanceMinor: accountProfile.balanceMinor,
      spendCapMinor: accountProfile.spendCapMinor,
      rawJson: accountProfile.raw,
    });

    const campaignMap = new Map<string, string>();
    for (const campaign of campaigns) {
      const saved = await this.repository.upsertCampaign(account.id, campaign);
      campaignMap.set(saved.metaCampaignId, saved.id);
    }

    const adSetMap = new Map<string, string>();
    for (const adSet of adSets) {
      const campaignId = campaignMap.get(adSet.campaign_id);
      if (!campaignId) {
        throw new AppError('Meta campaign parent was not persisted', 500, 'META_HIERARCHY_INCONSISTENT');
      }
      const saved = await this.repository.upsertAdSet(account.id, campaignId, adSet);
      adSetMap.set(saved.metaAdSetId, saved.id);
    }

    // Best effort: a video's length helps read where viewers drop off, but a failed read must never fail the sync.
    // A creative whose length is not known simply keeps no length.
    const videoLengths = await this.apiService
      .getVideoLengths(
        context,
        creatives.flatMap((creative) => (creative.video_id ? [creative.video_id] : [])),
      )
      .catch(() => new Map<string, number>());

    const creativeMap = new Map<string, string>();
    for (const creative of creatives) {
      const length = creative.video_id ? videoLengths.get(creative.video_id) : undefined;
      const saved = await this.repository.upsertCreative(
        account.id,
        length === undefined ? creative : { ...creative, videoLengthSeconds: length },
      );
      creativeMap.set(saved.metaCreativeId, saved.id);
    }

    const insightAdMap = new Map<string, string>();
    const insightAdCreatives = new Map<string, { creativeId: string | null; metaUpdatedAt: Date | null }>();
    for (const ad of ads) {
      const campaignId = campaignMap.get(ad.campaign_id);
      const adSetId = adSetMap.get(ad.adset_id);
      if (!campaignId || !adSetId) {
        throw new AppError('Meta ad parent was not persisted', 500, 'META_HIERARCHY_INCONSISTENT');
      }
      const externalCreativeId = ad.creative?.id;
      const creativeId = externalCreativeId ? creativeMap.get(externalCreativeId) ?? null : null;
      const saved = await this.repository.upsertAd(
        account.id,
        campaignId,
        adSetId,
        creativeId,
        ad,
      );
      insightAdMap.set(saved.metaAdId, saved.id);
      insightAdCreatives.set(saved.metaAdId, {
        creativeId,
        metaUpdatedAt: optionalProviderDate(ad.updated_time),
      });
    }

    const deleted = await this.repository.softDeleteMissing(account.id, {
      campaignIds: campaigns.map((campaign) => campaign.id),
      adSetIds: adSets.map((adSet) => adSet.id),
      creativeIds: creatives.map((creative) => creative.id),
      adIds: ads.map((ad) => ad.id),
    });
    await this.repository.markAccountSynced(account.id);

    // Project only after the native provider snapshot, tombstones and freshness timestamp are all
    // complete. Tests can inject a fake projector without weakening the production default.
    await this.canonicalProjection.projectMetaHierarchy(account.id);

    const recordsRead = 1 + campaigns.length + adSets.length + creatives.length + ads.length;
    const softDeleted = deleted.campaigns + deleted.adSets + deleted.creatives + deleted.ads;
    return {
      recordsRead,
      recordsWritten: recordsRead + softDeleted,
      // Active creative ownership comes only from this exact provider snapshot. The Insights layer
      // may merge retained local entity IDs for historical row linkage, but it must never source
      // creative-finalization evidence from those retained/deleted rows.
      insightHierarchy: {
        campaigns: campaignMap,
        adSets: adSetMap,
        ads: insightAdMap,
        adCreatives: insightAdCreatives,
        observedAt: hierarchyObservedAt,
      },
      breakdown: {
        adAccounts: 1,
        campaigns: campaigns.length,
        adSets: adSets.length,
        creatives: creatives.length,
        ads: ads.length,
        softDeletedCampaigns: deleted.campaigns,
        softDeletedAdSets: deleted.adSets,
        softDeletedCreatives: deleted.creatives,
        softDeletedAds: deleted.ads,
      },
    };
  }

  async listAdAccounts(storeId: string) {
    return toJsonSafe(await this.repository.listAdAccounts(storeId));
  }

  async listCampaigns(
    storeId: string,
    input: { adAccountId?: string; status?: string; page: number; limit: number },
  ) {
    return toJsonSafe(await this.repository.listCampaigns(storeId, input));
  }

  async listAdSets(
    storeId: string,
    input: { campaignId?: string; status?: string; page: number; limit: number },
  ) {
    return toJsonSafe(await this.repository.listAdSets(storeId, input));
  }

  async listAds(
    storeId: string,
    input: { campaignId?: string; adSetId?: string; status?: string; page: number; limit: number },
  ) {
    return toJsonSafe(await this.repository.listAds(storeId, input));
  }

  async getAd(storeId: string, metaAdId: string) {
    const ad = await this.repository.getAd(storeId, metaAdId);
    if (!ad) throw new AppError('Meta ad was not found', 404, 'META_AD_NOT_FOUND');
    return toJsonSafe(ad);
  }
}
