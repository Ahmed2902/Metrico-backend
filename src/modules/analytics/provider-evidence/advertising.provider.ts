import { analyticsWorkspace, type AnalyticsWorkspace } from '../core/analytics.workspace.js';
import { GoogleAdsAdvertisingEvidenceProvider } from '../../google-ads/evidence/google-ads.evidence-provider.js';
import { MetaRepository } from '../../meta/meta.repository.js';
import { TikTokRepository } from '../../tiktok/tiktok.repository.js';
import {
  advertisingAccountScopeService,
  type AdvertisingAccountScopeService,
} from '../../advertising-store/scope/advertising-account-scope.service.js';
import {
  canonicalPaidMediaReadService,
  type CanonicalPaidMediaReadService,
} from '../../advertising-store/read/canonical-paid-media.read.service.js';
import type { AdvertisingPlatform } from '../../advertising-store/advertising.types.js';
import type {
  AdvertisingEvidenceProvider,
  PaidMediaLevel,
  PaidMediaProviderCapabilities,
  PaidMediaReadQuery,
} from '../../advertising-store/support/evidence-provider.types.js';
export type {
  AdvertisingEvidenceProvider,
  PaidMediaLevel,
  PaidMediaProviderCapabilities,
  PaidMediaReadQuery,
} from '../../advertising-store/support/evidence-provider.types.js';
import { PROVIDER_METRIC_SUPPORT, supportsMetric } from '../../advertising-store/support/provider-metric-support.js';

function bounded(query: PaidMediaReadQuery = {}) {
  return {
    accountId: query.accountId,
    days: Math.min(Math.max(Math.trunc(query.days ?? 30), 1), 365),
    page: Math.max(Math.trunc(query.page ?? 1), 1),
    limit: Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), 100),
  };
}

export class MetaAdvertisingEvidenceProvider implements AdvertisingEvidenceProvider {
  readonly provider = 'META' as const;

  constructor(
    private readonly analytics: AnalyticsWorkspace = analyticsWorkspace,
    private readonly metaRepository: MetaRepository = new MetaRepository(),
    private readonly accountScope: AdvertisingAccountScopeService = advertisingAccountScopeService,
  ) {}

  capabilities(): PaidMediaProviderCapabilities {
    return {
      provider: this.provider,
      levels: ['CAMPAIGN', 'GROUP', 'AD', 'CREATIVE'],
      groupKinds: ['AD_SET'],
      groupLabel: 'Ad Set',
      supportsCreativeAnalytics: true,
      supportsVideoRetention: supportsMetric('META', 'videoRetention'),
      metrics: PROVIDER_METRIC_SUPPORT.META,
      attributionModel: 'PROVIDER_REPORTED',
      currencyPolicy: 'SEPARATE_BY_PROVIDER_CURRENCY',
      limitations: [
        'Meta conversion/value metrics are provider-reported attribution and are not Shopify purchase truth.',
        'Only merchant-selected Meta ad accounts are included.',
      ],
    };
  }

  private async selectedMetaAccountId(storeId: string, canonicalAccountId?: string) {
    if (!canonicalAccountId) return undefined;
    const connection = await this.metaRepository.findConnectionForStore(storeId);
    const [account] = await this.accountScope.resolve({
      storeId,
      provider: this.provider,
      selectedAccountExternalIds: connection?.selectedAdAccountIds ?? [],
      accountId: canonicalAccountId,
    });
    return account!.providerEntityId;
  }

  async overview(storeId: string, query: PaidMediaReadQuery = {}) {
    const normalized = bounded(query);
    const accountId = await this.selectedMetaAccountId(storeId, normalized.accountId);
    return {
      provider: this.provider,
      capabilities: this.capabilities(),
      evidence: await this.analytics.advertising(storeId, {
        days: normalized.days,
        ...(accountId ? { accountId } : {}),
      }),
    };
  }

  async list(storeId: string, level: PaidMediaLevel, query: PaidMediaReadQuery = {}) {
    const normalized = bounded(query);
    const accountId = await this.selectedMetaAccountId(storeId, normalized.accountId);
    const range = {
      days: normalized.days,
      page: normalized.page,
      limit: normalized.limit,
      ...(accountId ? { accountId } : {}),
    };
    const evidence =
      level === 'CAMPAIGN'
        ? await this.analytics.campaigns(storeId, range)
        : level === 'GROUP'
          ? await this.analytics.adSets(storeId, range)
          : level === 'AD'
            ? await this.analytics.ads(storeId, range)
            : await this.analytics.creatives(storeId, range);
    return { provider: this.provider, level, capabilities: this.capabilities(), evidence };
  }

  async detail(
    storeId: string,
    level: PaidMediaLevel,
    entityId: string,
    query: PaidMediaReadQuery = {},
  ) {
    const normalized = bounded(query);
    const accountId = await this.selectedMetaAccountId(storeId, normalized.accountId);
    const range = { days: normalized.days, ...(accountId ? { accountId } : {}) };
    const evidence =
      level === 'CAMPAIGN'
        ? await this.analytics.campaign(storeId, entityId, range)
        : level === 'GROUP'
          ? await this.analytics.adSet(storeId, entityId, range)
          : level === 'AD'
            ? await this.analytics.ad(storeId, entityId, range)
            : await this.analytics.creative(storeId, entityId, range);
    return { provider: this.provider, level, capabilities: this.capabilities(), evidence };
  }
}

export class TikTokAdvertisingEvidenceProvider implements AdvertisingEvidenceProvider {
  readonly provider = 'TIKTOK' as const;

  constructor(
    private readonly canonicalReads: CanonicalPaidMediaReadService = canonicalPaidMediaReadService,
    private readonly tiktokRepository: TikTokRepository = new TikTokRepository(),
  ) {}

  capabilities(): PaidMediaProviderCapabilities {
    return {
      provider: this.provider,
      levels: ['CAMPAIGN', 'GROUP', 'AD'],
      groupKinds: ['AD_GROUP'],
      groupLabel: 'Ad Group',
      supportsCreativeAnalytics: false,
      supportsVideoRetention: supportsMetric('TIKTOK', 'videoRetention'),
      metrics: PROVIDER_METRIC_SUPPORT.TIKTOK,
      attributionModel: 'PROVIDER_REPORTED',
      currencyPolicy: 'SEPARATE_BY_PROVIDER_CURRENCY',
      limitations: [
        'TikTok conversion/value metrics are provider-reported attribution and are not Shopify purchase truth.',
        'Only merchant-selected TikTok advertisers are included.',
        'TikTok canonical reads support a maximum 90-day reporting window.',
        'TikTok native tables remain ingestion/rollback evidence; production hierarchy and metric reads use canonical Advertising* tables.',
        'TikTok creative-level normalized analytics are not exposed until trustworthy first-class creative evidence is available.',
      ],
    };
  }

  private async selectedAdvertiserIds(storeId: string) {
    const connection = await this.tiktokRepository.findConnectionForStore(storeId);
    return connection?.selectedAdvertiserIds ?? [];
  }

  async overview(storeId: string, query: PaidMediaReadQuery = {}) {
    const normalized = bounded(query);
    const selectedAccountExternalIds = await this.selectedAdvertiserIds(storeId);
    const evidence = await this.canonicalReads.overview({
      storeId,
      provider: this.provider,
      selectedAccountExternalIds,
      accountId: normalized.accountId,
      days: Math.min(normalized.days, 90),
    });
    return { provider: this.provider, capabilities: this.capabilities(), evidence };
  }

  async list(storeId: string, level: PaidMediaLevel, query: PaidMediaReadQuery = {}) {
    if (level === 'CREATIVE') {
      return {
        provider: this.provider,
        level,
        capabilities: this.capabilities(),
        unsupported: true,
        reason: 'TikTok creative-level normalized analytics are not available in Metrico yet.',
      };
    }
    const normalized = bounded(query);
    const selectedAccountExternalIds = await this.selectedAdvertiserIds(storeId);
    const evidence = await this.canonicalReads.list({
      storeId,
      provider: this.provider,
      selectedAccountExternalIds,
      accountId: normalized.accountId,
      level,
      days: Math.min(normalized.days, 90),
      page: normalized.page,
      limit: normalized.limit,
    });
    return { provider: this.provider, level, capabilities: this.capabilities(), evidence };
  }

  async detail(
    storeId: string,
    level: PaidMediaLevel,
    entityId: string,
    query: PaidMediaReadQuery = {},
  ) {
    if (level === 'CREATIVE') {
      return {
        provider: this.provider,
        level,
        capabilities: this.capabilities(),
        unsupported: true,
        reason: 'TikTok creative-level normalized analytics are not available in Metrico yet.',
      };
    }
    const normalized = bounded(query);
    const selectedAccountExternalIds = await this.selectedAdvertiserIds(storeId);
    const evidence = await this.canonicalReads.detail({
      storeId,
      provider: this.provider,
      selectedAccountExternalIds,
      accountId: normalized.accountId,
      level,
      entityId,
      days: Math.min(normalized.days, 90),
    });
    return {
      provider: this.provider,
      level,
      capabilities: this.capabilities(),
      evidence,
      limitations: evidence.item
        ? []
        : ['No matching entity is available within the connected store and merchant-selected TikTok advertisers.'],
    };
  }
}

export class AdvertisingProviderRegistry {
  private readonly providers = new Map<AdvertisingPlatform, AdvertisingEvidenceProvider>();

  constructor(
    providers: AdvertisingEvidenceProvider[] = [
      new MetaAdvertisingEvidenceProvider(),
      new TikTokAdvertisingEvidenceProvider(),
      new GoogleAdsAdvertisingEvidenceProvider(),
    ],
  ) {
    for (const provider of providers) this.providers.set(provider.provider, provider);
  }

  get(provider: AdvertisingPlatform) {
    const adapter = this.providers.get(provider);
    if (!adapter) throw new Error(`Unsupported paid-media provider: ${provider}`);
    return adapter;
  }

  supportedProviders() {
    return [...this.providers.keys()];
  }

  capabilities() {
    return [...this.providers.values()].map((provider) => provider.capabilities());
  }
}

export const advertisingProviderRegistry = new AdvertisingProviderRegistry();
