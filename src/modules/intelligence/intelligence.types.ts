import type { DecisionDraft } from './findings/decision.types.js';
export interface HistoricalMetrics {
  spend: number;
  impressions: number;
  reach: number | null;
  clicks: number;
  purchases: number;
  purchaseValue: number;
  roas: number | null;
  cpa: number | null;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  frequency: number | null;
}

export interface EvidenceWindow {
  start: Date;
  end: Date;
  current: HistoricalMetrics;
  comparison: HistoricalMetrics;
}

export interface CampaignEvidence extends EvidenceWindow {
  entityId: string;
  externalEntityId: string;
  name: string;
  currency: string;
  spendShare: number;
}

export interface CreativeEvidence extends EvidenceWindow {
  entityId: string;
  externalEntityId: string;
  name: string;
  currency: string;
  spendShare: number;
}

export interface ProductEvidence {
  entityId: string;
  externalEntityId: string;
  name: string;
  currency: string;
  /** Null when a line of the product cannot be read (docs/ORDER_DISCOUNTS.md). */
  revenue: number | null;
  netRevenue: number | null;
  units: number;
  /** Null when the product's revenue or the total it is a share of is unknown: no rule may compare it then. */
  revenueShare: number | null;
  mappedMetaSpend: number;
  mappedImpressions: number;
  mappedSpendShare: number;
  mappedProviderValue: number;
  providerRoas: number | null;
  mappingConfidence: number;
  mappingCoverage: number;
  contributionBeforeAds: number | null;
  contributionAfterAds: number | null;
  costCoverage: number;
  inventoryTrusted: boolean;
  stockAvailable: number | null;
  recentUnitsPerDay: number | null;
  daysCover: number | null;
}

export interface SharedExposureProductEvidence {
  entityId: string;
  externalEntityId: string;
  name: string;
  stockAvailable: number | null;
  recentUnitsPerDay: number | null;
  daysCover: number | null;
}

export interface SharedExposureEvidence {
  entityId: string;
  externalEntityId: string;
  name: string;
  currency: string;
  scope: 'MULTI_PRODUCT' | 'COLLECTION';
  scopeConfidence: number;
  merchantConfirmed: boolean;
  sharedAdSpend: number;
  impressions: number;
  inventoryTrusted: boolean;
  products: SharedExposureProductEvidence[];
  collectionMembershipTruncated: boolean;
  collections: Array<{
    id: string;
    shopifyCollectionId: string;
    title: string;
    handle: string | null;
    productCount: number;
    evaluatedProductCount: number;
    membershipTruncated: boolean;
  }>;
}

export type StorefrontFunnelDropStage =
  | 'SESSION_TO_PRODUCT'
  | 'PRODUCT_TO_CART'
  | 'CART_TO_CHECKOUT'
  | 'CHECKOUT_TO_PURCHASE';

export interface StorefrontBehaviorMetrics {
  sessions: number;
  productViewSessions: number;
  addToCartSessions: number;
  cartViewSessions: number;
  cartViewCheckoutSessions: number;
  cartViewPurchaseSessions: number;
  checkoutStartSessions: number;
  checkoutStartPurchaseSessions: number;
  checkoutCompletedSessions: number;
  linkedPurchaseSessions: number;
  productViewRate: number | null;
  viewToCartRate: number | null;
  cartViewToCheckoutRate: number | null;
  cartViewToPurchaseRate: number | null;
  cartAbandonmentRate: number | null;
  checkoutCompletionRate: number | null;
  checkoutAbandonmentRate: number | null;
  linkedPurchaseRate: number | null;
  largestFunnelDropStage: StorefrontFunnelDropStage | null;
  largestFunnelDropRate: number | null;
}

export interface StorefrontBehaviorEvidence {
  dimension: 'STORE' | 'PRODUCT' | 'LANDING_PAGE';
  entityId: string | null;
  externalEntityId: string | null;
  name: string;
  current: StorefrontBehaviorMetrics;
  comparison: StorefrontBehaviorMetrics;
  sourceRowCount: number;
}

export interface CommerceHealthMetrics {
  orders: number;
  orderValue: number;
  refunds: number;
  discounts: number;
  refundRate: number | null;
  discountRate: number | null;
  newOrders: number;
  returningOrders: number;
  unknownCustomerOrders: number;
  knownCustomerCoverage: number | null;
  returningOrderShare: number | null;
}

export interface CommerceHealthEvidence {
  current: CommerceHealthMetrics;
  comparison: CommerceHealthMetrics;
}

export type RecommendationCategory =
  | 'CAMPAIGN_EFFICIENCY'
  | 'ADSET_EFFICIENCY'
  | 'AD_EFFICIENCY'
  | 'CREATIVE_FATIGUE'
  | 'VIDEO_RETENTION'
  | 'UNDEREXPOSED_PRODUCT'
  | 'PAID_COMMERCE_MISMATCH'
  | 'MARGIN_TRAP'
  | 'INVENTORY_SPEND_CONFLICT'
  | 'INVENTORY_RISK'
  | 'STOREFRONT_FUNNEL'
  | 'PRODUCT_CONVERSION'
  | 'LANDING_PAGE_QUALITY'
  | 'COMMERCE_HEALTH'
  | 'MAPPING_HEALTH'
  | 'ATTRIBUTION_HEALTH'
  | 'PAID_MEDIA_EFFICIENCY'
  | 'PAID_MEDIA_DELIVERY'
  | 'PRODUCT_ADS_ECONOMICS'
  | 'DATA_QUALITY';

export type RecommendationSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type RecommendationEntityType =
  | 'STORE'
  | 'AD_ACCOUNT'
  | 'CAMPAIGN'
  | 'GROUP'
  | 'AD_SET'
  | 'AD'
  | 'CREATIVE'
  | 'PRODUCT'
  | 'VARIANT'
  | 'COLLECTION'
  | 'LANDING_PAGE';

export type RecommendationEvidenceQuality = 'HIGH' | 'MEDIUM' | 'LOW';
export type RecommendationAttributionPrecision =
  | 'META_PROVIDER'
  | 'PROVIDER_REPORTED'
  | 'EXACT_PRODUCT'
  | 'SHARED_MULTI_PRODUCT'
  | 'COLLECTION'
  | 'STORE'
  | 'FIRST_PARTY_OBSERVED'
  | 'SHOPIFY_COMMERCE'
  | 'UNKNOWN';

export type DecisionAction =
  | 'SCALE'
  | 'HOLD'
  | 'REDUCE'
  | 'PAUSE'
  | 'TEST'
  | 'INVESTIGATE';

export type DecisionConfidence = 'LOW' | 'MEDIUM' | 'HIGH';
export type RecommendationLifecycleState = 'OPEN' | 'REVIEWED' | 'DISMISSED' | 'RESOLVED';

export interface RecommendationLimitation {
  code: string;
  message: string;
}

export interface RecommendationDraft {
  ruleId: string;
  ruleVersion: string;
  category: RecommendationCategory;
  severity: RecommendationSeverity;
  entityType: RecommendationEntityType;
  entityId: string | null;
  externalEntityId: string | null;
  /** Human-readable entity label used by clients to distinguish same-rule findings. */
  entityName?: string | null;
  title: string;
  summary: string;
  suggestedAction: string;
  impactScore: number;
  confidenceScore: number;
  urgencyScore: number;
  evidenceQuality: RecommendationEvidenceQuality;
  attributionPrecision: RecommendationAttributionPrecision;
  limitations: RecommendationLimitation[];
  observationStart: Date;
  observationEnd: Date;
  comparisonStart: Date | null;
  comparisonEnd: Date | null;
  evidence: Record<string, unknown>;
  blockers?: Record<string, unknown>;
  /** What to do, to which entity, by how much and what it is worth (AHM-250). Optional: older rules give none. */
  decision?: DecisionDraft;
}

export interface RecommendationDecisionMetadata {
  decisionAction: DecisionAction;
  decisionConfidence: DecisionConfidence;
  decisionBasis: 'DETERMINISTIC_RULE';
  decisionMessage: string;
}

export interface DataQualityEvidence {
  code: string;
  status: 'HEALTHY' | 'WARNING' | 'BLOCKED';
  surface: string;
  message: string;
  metrics?: Record<string, unknown>;
}
