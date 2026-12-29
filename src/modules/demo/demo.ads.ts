import type { AdvertisingProvider, Prisma, PrismaClient } from '../../generated/prisma/client.js';

/**
 * The demo's three ad platforms: their accounts, campaigns and ads, and what each platform reports about a day of an ad. Every number of
 * the stories comes from `demo.fixture.ts`; this file only writes it the way the platform's own sync stores it, so the pages show for each
 * platform what they show for a real one (landing page views and add to cart for Meta, 2-second and 6-second views for TikTok, neither
 * for Google).
 */
export type DemoAdProvider = Extract<AdvertisingProvider, 'META' | 'TIKTOK' | 'GOOGLE_ADS'>;

const PLATFORMS: Record<DemoAdProvider, { key: string; name: string; entityId: string; syncResource: string; status: string; objective: string | null; campaignType: string | null; groupKind: 'AD_SET' | 'AD_GROUP'; optimizationGoal: string | null; format: string }> = {
  META: { key: 'meta', name: 'Meta ads account', entityId: 'demo-meta-account', syncResource: 'AdInsightsDaily', status: 'ACTIVE', objective: 'OUTCOME_SALES', campaignType: null, groupKind: 'AD_SET', optimizationGoal: 'OFFSITE_CONVERSIONS', format: 'VIDEO' },
  TIKTOK: { key: 'tiktok', name: 'TikTok ads account', entityId: 'demo-tiktok-advertiser', syncResource: 'AdInsightsDaily', status: 'ENABLE', objective: 'WEB_CONVERSIONS', campaignType: null, groupKind: 'AD_GROUP', optimizationGoal: 'CONVERT', format: 'SINGLE_VIDEO' },
  GOOGLE_ADS: { key: 'google', name: 'Google Ads account', entityId: 'demo-google-customer', syncResource: 'AdSync', status: 'ENABLED', objective: null, campaignType: 'SHOPPING', groupKind: 'AD_GROUP', optimizationGoal: null, format: 'SHOPPING_PRODUCT_AD' },
};
export const DEMO_AD_PROVIDERS = Object.keys(PLATFORMS) as DemoAdProvider[];

/** How the live pixel reads a visit from an ad of the platform. A Google link carries no campaign id that Metrico reads. */
export const DEMO_PAID_VISIT: Record<DemoAdProvider, { source: 'META' | 'TIKTOK' | 'GOOGLE'; channel: 'PAID_SOCIAL' | 'PAID_SEARCH'; utmSource: string; utmMedium: string }> = {
  META: { source: 'META', channel: 'PAID_SOCIAL', utmSource: 'facebook', utmMedium: 'paid_social' },
  TIKTOK: { source: 'TIKTOK', channel: 'PAID_SOCIAL', utmSource: 'tiktok', utmMedium: 'paid_social' },
  GOOGLE_ADS: { source: 'GOOGLE', channel: 'PAID_SEARCH', utmSource: 'google', utmMedium: 'paid_search' },
};
/** The columns of a visit's touch that say which ad campaign it came from. */
export const demoPaidTouch = (provider: DemoAdProvider, campaignExternalId: string | null) => {
  const visit = DEMO_PAID_VISIT[provider];
  return {
    utmSource: visit.utmSource, utmMedium: visit.utmMedium,
    metaCampaignExternalId: provider === 'META' ? campaignExternalId : null,
    tiktokCampaignExternalId: provider === 'TIKTOK' ? campaignExternalId : null,
    acquisitionChannel: visit.channel, acquisitionProvider: visit.source, acquisitionBasis: 'UTM', acquisitionPaid: true, acquisitionVersion: 1,
  };
};

type Store = { id: string; currencyCode: string; ianaTimezone: string };

/** One connected account per platform. Returns the account ids. */
export async function seedDemoAdAccounts(client: PrismaClient, store: Store, now: Date, id: (key: string) => string): Promise<Record<DemoAdProvider, string>> {
  const accounts = {} as Record<DemoAdProvider, string>;
  for (const provider of DEMO_AD_PROVIDERS) {
    const platform = PLATFORMS[provider];
    const connection = await client.adConnection.create({ data: { id: id(platform.key), storeId: store.id, provider, accessTokenCiphertext: 'DEMO_NO_CREDENTIALS', apiVersion: 'demo', lastSyncedAt: now } });
    await client.syncRun.create({ data: { provider, adConnectionId: connection.id, resourceType: platform.syncResource, mode: 'HISTORICAL', apiVersion: 'demo', status: 'SUCCEEDED', finishedAt: now } });
    const accountId = id(provider === 'TIKTOK' ? 'account' : `account:${platform.key}`);
    accounts[provider] = accountId;
    const shared = { id: accountId, storeId: store.id, status: 'ACTIVE' };
    await client.advertisingAccount.create({ data: { ...shared, provider, providerEntityId: platform.entityId, name: platform.name, currency: store.currencyCode, timezone: store.ianaTimezone, lastSyncedAt: now } });
    const native = { ...shared, adConnectionId: connection.id, selected: true };
    if (provider === 'TIKTOK') await client.tikTokAdvertiser.create({ data: { ...native, advertiserId: platform.entityId, name: platform.name, currency: store.currencyCode, timezone: store.ianaTimezone, lastSyncedAt: now } });
    if (provider === 'META') await client.metaAdAccount.create({ data: { ...native, metaAccountId: platform.entityId, name: platform.name, currency: store.currencyCode, timezoneName: store.ianaTimezone, lastSyncedAt: now } });
    if (provider === 'GOOGLE_ADS') await client.googleAdsCustomer.create({ data: { ...native, customerId: platform.entityId, descriptiveName: platform.name, currencyCode: store.currencyCode, timeZone: store.ianaTimezone } });
  }
  return accounts;
}

export async function seedDemoCampaign(client: PrismaClient, input: { provider: DemoAdProvider; accountId: string; campaignId: string; groupId: string; externalId: string; groupExternalId: string; name: string; groupName: string; dailyBudget: number; start: Date; objective?: string }) {
  const { provider, accountId, campaignId, groupId, externalId, groupExternalId, name, groupName, dailyBudget, start } = input;
  const platform = { ...PLATFORMS[provider], ...(input.objective ? { objective: input.objective, optimizationGoal: 'REACH' } : {}) };
  const budget = { budgetMode: 'DAILY', budgetAmount: dailyBudget };
  await client.advertisingCampaign.create({
    data: { id: campaignId, accountId, providerEntityId: externalId, name, status: platform.status, effectiveStatus: 'ACTIVE', objective: platform.objective, campaignType: platform.campaignType, ...budget, providerCreatedAt: start },
  });
  await client.advertisingGroup.create({
    data: { id: groupId, accountId, campaignId, providerEntityId: groupExternalId, name: groupName, kind: platform.groupKind, status: platform.status, effectiveStatus: 'ACTIVE', optimizationGoal: platform.optimizationGoal, ...budget },
  });
  if (provider === 'TIKTOK') {
    await client.tikTokCampaign.create({ data: { id: campaignId, advertiserDbId: accountId, tiktokCampaignId: externalId, name, objectiveType: platform.objective, operationStatus: platform.status, secondaryStatus: 'CAMPAIGN_STATUS_ENABLE' } });
    await client.tikTokAdGroup.create({ data: { id: groupId, advertiserDbId: accountId, campaignId, tiktokAdGroupId: groupExternalId, name: groupName, operationStatus: platform.status, optimizationGoal: platform.optimizationGoal } });
  }
  if (provider === 'META') {
    const native = { adAccountId: accountId, status: platform.status, configuredStatus: platform.status, effectiveStatus: 'ACTIVE' };
    await client.metaCampaign.create({ data: { ...native, id: campaignId, metaCampaignId: externalId, name, objective: platform.objective, metaCreatedAt: start } });
    await client.metaAdSet.create({ data: { ...native, id: groupId, campaignId, metaAdSetId: groupExternalId, name: groupName, optimizationGoal: platform.optimizationGoal } });
  }
}

export async function seedDemoAd(client: PrismaClient, input: {
  provider: DemoAdProvider; accountId: string; campaignId: string; groupId: string; adId: string; creativeId: string; externalId: string; creativeExternalId: string; videoId: string;
  name: string; landingPageUrl: string; imageUrl: string | null; start: Date;
  product: { productId: string; variantId: string; shopifyProductId: string; shopifyVariantId: string; title: string };
  /** False: the ad shows the brand, so no product is linked to it. */
  linked?: boolean;
}) {
  const { provider, accountId, campaignId, groupId, adId, creativeId, externalId, creativeExternalId, name, landingPageUrl, imageUrl, start, product } = input;
  const platform = PLATFORMS[provider];
  // A shopping ad is made from the product itself: a picture, no video.
  const video = provider === 'GOOGLE_ADS' ? {} : { videoId: input.videoId, providerData: { demo: true, videoLengthSeconds: 21 } };
  const evidence = { demo: true, shopifyProductId: product.shopifyProductId, shopifyVariantId: product.shopifyVariantId };
  const linked = input.linked !== false;
  const target = linked ? { targetScope: 'VARIANT' as const, targetScopeConfidence: 1, targetScopeEvidence: evidence } : {};
  const mapping = { productId: product.productId, variantId: product.variantId, granularity: 'VARIANT' as const, source: 'MANUAL' as const, confidence: 1, isMerchantConfirmed: true, validFrom: start, evidenceJson: evidence };
  const creative = { name, title: product.title, callToActionType: 'SHOP_NOW', imageUrl, thumbnailUrl: imageUrl };
  await client.advertisingCreative.create({ data: { ...creative, id: creativeId, accountId, providerEntityId: creativeExternalId, ...video, providerCreatedAt: start } });
  await client.advertisingAd.create({ data: { ...target, id: adId, accountId, campaignId, groupId, creativeId, providerEntityId: externalId, name, status: platform.status, effectiveStatus: 'ACTIVE', format: platform.format, landingPageUrl } });
  if (linked) await client.advertisingProductMapping.create({ data: { ...mapping, adId, providerProductId: product.shopifyVariantId } });
  if (provider === 'TIKTOK') {
    await client.tikTokAd.create({ data: { ...target, id: adId, advertiserDbId: accountId, campaignId, adGroupId: groupId, tiktokAdId: externalId, name, operationStatus: platform.status, adFormat: platform.format, landingPageUrl } });
    if (linked) await client.tikTokAdProductMapping.create({ data: { ...mapping, tiktokAdId: adId } });
  }
  if (provider === 'META') {
    await client.metaCreative.create({ data: { ...creative, id: creativeId, adAccountId: accountId, metaCreativeId: creativeExternalId, videoId: input.videoId, linkUrl: landingPageUrl, metaCreatedAt: start } });
    await client.metaAd.create({ data: { ...target, id: adId, adAccountId: accountId, campaignId, adSetId: groupId, creativeId, metaAdId: externalId, name, configuredStatus: platform.status, effectiveStatus: 'ACTIVE' } });
    if (linked) await client.adProductMapping.create({ data: { ...mapping, metaAdId: adId, landingUrl: landingPageUrl } });
  }
}

/** One day of one ad, before it is written in the platform's words. */
export type DemoAdDay = {
  accountId: string; campaignId: string; groupId: string; adId: string; creativeId: string; date: Date; dateText: string; currency: string;
  spend: number; impressions: number; clicks: number; frequency: number; conversions: number; conversionValue: number;
  hookRate: number; holdRate: number; syncedAt: Date;
};
export type DemoAdRows = {
  metrics: Prisma.AdvertisingDailyMetricCreateManyInput[];
  tiktok: Prisma.TikTokInsightDailyCreateManyInput[];
  meta: Prisma.MetaInsightDailyCreateManyInput[];
};

/** What Meta sends for the day: the steps after the click and how the video was watched. */
function metaMetrics(day: DemoAdDay) {
  const linkClicks = Math.round(day.clicks * 0.88);
  const landingPageViews = Math.round(linkClicks * 0.8);
  const checkouts = Math.max(day.conversions, Math.round(landingPageViews * 0.06));
  const addToCart = Math.max(checkouts, Math.round(landingPageViews * 0.12));
  const plays = Math.round(day.impressions * 0.62);
  const sec3 = Math.round(day.impressions * day.hookRate);
  const action = (action_type: string, value: number) => ({ action_type, value: String(value) });
  const total = (value: number) => [action('video_view', value)];
  return {
    inlineLinkClicks: linkClicks,
    outboundClicks: [action('outbound_click', linkClicks)],
    actions: [
      action('link_click', linkClicks), action('landing_page_view', landingPageViews), action('omni_add_to_cart', addToCart), action('omni_initiated_checkout', checkouts), action('video_view', sec3),
      ...(day.conversions > 0 ? [action('omni_purchase', day.conversions)] : []),
    ],
    videoMetrics: { plays: total(plays), sec3: total(sec3), thruplay: total(Math.round(sec3 * day.holdRate)), p25: total(Math.round(sec3 * 0.8)), p50: total(Math.round(sec3 * 0.55)), p75: total(Math.round(sec3 * 0.38)), p95: total(Math.round(sec3 * 0.26)), p100: total(Math.round(sec3 * 0.22)), avgTime: total(6) },
  };
}

/** Video checkpoints as TikTok reports them: 2-second views (the hook), 6-second views (the hold) and the quartiles of plays. */
function tiktokMetrics(day: DemoAdDay) {
  const hookViews = Math.round(day.impressions * day.hookRate);
  return {
    videoPlayActions: Math.round(day.impressions * 0.62), videoWatched2s: hookViews, videoWatched6s: Math.round(hookViews * day.holdRate),
    videoViewsP25: Math.round(hookViews * 0.8), videoViewsP50: Math.round(hookViews * 0.55), videoViewsP75: Math.round(hookViews * 0.38), videoViewsP100: Math.round(hookViews * 0.22),
  };
}

export function addDemoAdDay(rows: DemoAdRows, provider: DemoAdProvider, day: DemoAdDay) {
  const { accountId, campaignId, groupId, adId, creativeId, date, dateText, currency, spend, clicks, frequency, conversions, conversionValue, syncedAt } = day;
  const impressions = BigInt(day.impressions);
  const key = `demo:${adId}:${dateText}`;
  const shared = { campaignId, adId, date, spend, impressions, clicks: BigInt(clicks), syncedAt };
  const providerMetrics = provider === 'META' ? metaMetrics(day) : provider === 'TIKTOK' ? tiktokMetrics(day) : {};
  // Google does not send how often the same person saw a shopping ad.
  rows.metrics.push({ ...shared, accountId, groupId, creativeIdSnapshot: creativeId, metricKey: key, level: 'AD', currency, conversions, conversionValue, frequency: provider === 'GOOGLE_ADS' ? null : frequency, providerMetrics });
  if (provider === 'TIKTOK')
    rows.tiktok.push({ ...shared, advertiserDbId: accountId, adGroupId: groupId, insightKey: key, level: 'AD', accountCurrency: currency, conversions, conversionValue, frequency, ...tiktokMetrics(day) });
  if (provider === 'META') {
    const { inlineLinkClicks, videoMetrics } = metaMetrics(day);
    rows.meta.push({ ...shared, adAccountId: accountId, adSetId: groupId, creativeIdSnapshot: creativeId, creativeSnapshotTracked: true, insightKey: key, level: 'AD', accountCurrency: currency, reach: BigInt(Math.round(day.impressions / frequency)), frequency, inlineLinkClicks: BigInt(inlineLinkClicks), outboundClicks: BigInt(inlineLinkClicks), objective: PLATFORMS.META.objective, videoMetrics });
  }
}

export type DemoAdTotal = { level: 'ACCOUNT' | 'CAMPAIGN' | 'GROUP'; provider: DemoAdProvider; accountId: string; campaignId?: string; groupId?: string; spend: number; impressions: number; clicks: number; conversions: number; conversionValue: number };

/** The day's totals of an account, campaign or group, as the platforms report them next to the ads. */
export function addDemoAdTotal(rows: DemoAdRows, key: string, total: DemoAdTotal, day: { date: Date; dateText: string; currency: string; syncedAt: Date }) {
  const round = (n: number) => Math.round(n * 100) / 100;
  const { level, provider, accountId, campaignId, groupId, conversions } = total;
  const metricKey = `demo:${key}:${day.dateText}`;
  const shared = { campaignId, date: day.date, spend: round(total.spend), impressions: BigInt(total.impressions), clicks: BigInt(total.clicks), syncedAt: day.syncedAt };
  const conversionValue = round(total.conversionValue);
  rows.metrics.push({ ...shared, accountId, groupId, level, metricKey, currency: day.currency, conversions, conversionValue });
  if (provider === 'TIKTOK')
    rows.tiktok.push({ ...shared, advertiserDbId: accountId, adGroupId: groupId, level: level === 'ACCOUNT' ? 'ADVERTISER' : level === 'GROUP' ? 'ADGROUP' : 'CAMPAIGN', insightKey: metricKey, accountCurrency: day.currency, conversions, conversionValue });
}

/**
 * Money left to spend, so the "days of spend left" page has every case (AHM-298): TikTok's balance covers about a day and a half at last
 * week's pace, Meta is far from its spending limit, and Google does not say.
 */
export async function seedDemoAdFunds(client: PrismaClient, accounts: Record<DemoAdProvider, string>, metrics: Prisma.AdvertisingDailyMetricCreateManyInput[], now: Date) {
  const round = (n: number) => Math.round(n * 100) / 100;
  const weekAgo = new Date(now.getTime() - 8 * 86_400_000);
  const perDay = (accountId: string) => metrics.reduce((sum, m) => (m.accountId === accountId && m.level === 'ACCOUNT' && (m.date as Date) > weekAgo ? sum + Number(m.spend) : sum), 0) / 7;
  const balance = round(perDay(accounts.TIKTOK) * 1.5);
  await client.advertisingAccount.update({ where: { id: accounts.TIKTOK }, data: { providerData: { balance } } });
  await client.tikTokAdvertiser.update({ where: { id: accounts.TIKTOK }, data: { balance } });
  const spent = Math.round(perDay(accounts.META) * 60 * 100);
  const cap = Math.round(perDay(accounts.META) * 100 * 100);
  await client.advertisingAccount.update({ where: { id: accounts.META }, data: { providerData: { spendCapMinor: cap, amountSpentMinor: spent } } });
}

/** Ad money goes up and down with the day of the week, and each week a little differently. Every week adds up to seven ordinary days, so no story changes. */
const WEEKS = [
  [1.12, 0.88, 0.84, 0.93, 1.02, 1.17, 1.04],
  [0.96, 1.05, 0.81, 1.09, 0.9, 1.14, 1.05],
  [1.18, 0.92, 0.95, 0.83, 1.07, 0.97, 1.08],
];
export const demoDayFactor = (day: number, campaign: number) => WEEKS[(Math.floor(day / 7) + campaign) % WEEKS.length]![(day + campaign * 2) % 7]!;
