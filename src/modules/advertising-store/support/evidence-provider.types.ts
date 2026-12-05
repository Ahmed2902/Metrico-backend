import type { AdvertisingDeliveryGroupKind, AdvertisingPlatform } from '../advertising.types.js';
import type { MetricSupport, PaidMediaMetric } from './provider-metric-support.js';

export type PaidMediaLevel = 'CAMPAIGN' | 'GROUP' | 'AD' | 'CREATIVE';

export interface PaidMediaReadQuery {
  /** Canonical AdvertisingAccount.id. When supplied it must belong to this store/provider selection. */
  accountId?: string;
  days?: number;
  page?: number;
  limit?: number;
}

export interface PaidMediaProviderCapabilities {
  provider: AdvertisingPlatform;
  levels: PaidMediaLevel[];
  groupKinds: AdvertisingDeliveryGroupKind[];
  groupLabel: 'Ad Set' | 'Ad Group' | 'Ad Group / Asset Group';
  supportsCreativeAnalytics: boolean;
  supportsVideoRetention: boolean;
  /** Per-metric support. An unsupported metric is Unknown for this provider, never 0. */
  metrics: Record<PaidMediaMetric, MetricSupport>;
  attributionModel: 'PROVIDER_REPORTED';
  currencyPolicy: 'SEPARATE_BY_PROVIDER_CURRENCY';
  limitations: string[];
}

/**
 * Minimal provider-neutral paid-media application boundary.
 *
 * Consumer vocabulary is Account -> Campaign -> Group -> Ad -> Creative/Asset. Provider-specific
 * labels and structural kinds are capabilities/presentation metadata and never leak into the level
 * selector. Ingestion may retain native provider tables for rollback, but runtime reads should use
 * canonical Advertising* persistence whenever that provider has completed canonical cutover.
 */
export interface AdvertisingEvidenceProvider {
  readonly provider: AdvertisingPlatform;
  capabilities(): PaidMediaProviderCapabilities;
  overview(storeId: string, query?: PaidMediaReadQuery): Promise<unknown>;
  list(storeId: string, level: PaidMediaLevel, query?: PaidMediaReadQuery): Promise<unknown>;
  detail(storeId: string, level: PaidMediaLevel, entityId: string, query?: PaidMediaReadQuery): Promise<unknown>;
}
