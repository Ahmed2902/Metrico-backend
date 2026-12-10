export const V1_TRIAL_DAYS = 14;

export const STRIDE_PLAN_CATALOG = {
  ESSENTIALS: {
    code: 'ESSENTIALS' as const,
    name: 'Essentials',
    monthlyUsd: 34.99,
    currency: 'USD' as const,
    billingPeriod: 'EVERY_30_DAYS' as const,
    /** Everyone who can open the store: the Owner, each active member and each pending invitation (AHM-85). */
    maxSeats: 3,
    /** Every connected ad channel. `null` means no channel limit. */
    maxAdChannels: null,
    recommendationLimit: 10,
    sessionExplorer: true,
    storefrontFunnels: true,
    /** Ad-level, creative and product × ads reads. Campaign-level ad analytics are open to every plan. */
    productAds: false,
    inventoryIntelligence: true,
    commerceIntelligence: true,
    weeklyBriefs: true,
    readOnlyMcp: true,
    visitorJourneys: true,
    advancedAttribution: true,
    /** Findings that compare channels with each other (budget moves between Meta, TikTok and Google). */
    crossChannelIntelligence: false,
    serverSideConversions: 'ALL_CONFIGURED_PROVIDERS' as const,
  },
  PRO: {
    code: 'PRO' as const,
    name: 'Pro',
    monthlyUsd: 49.99,
    currency: 'USD' as const,
    billingPeriod: 'EVERY_30_DAYS' as const,
    maxSeats: 10,
    maxAdChannels: null,
    recommendationLimit: 50,
    sessionExplorer: true,
    storefrontFunnels: true,
    productAds: true,
    inventoryIntelligence: true,
    commerceIntelligence: true,
    weeklyBriefs: true,
    readOnlyMcp: true,
    visitorJourneys: true,
    advancedAttribution: true,
    crossChannelIntelligence: true,
    serverSideConversions: 'ALL_CONFIGURED_PROVIDERS' as const,
  },
} as const;

export type V1BillingPlan = keyof typeof STRIDE_PLAN_CATALOG;
export type V1AdProvider = 'META' | 'TIKTOK' | 'GOOGLE_ADS';
