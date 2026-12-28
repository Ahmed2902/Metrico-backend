export type AdsProvider = 'META' | 'TIKTOK' | 'GOOGLE_ADS';
export const ADS_PROVIDERS: readonly AdsProvider[] = ['META', 'TIKTOK', 'GOOGLE_ADS'];

export interface ProviderLabel {
  provider: AdsProvider;
  /** The plain name. */
  label: string;
  /** What a screen shows. Google Ads is always "(Beta)" until it leaves beta. */
  displayLabel: string;
  beta: boolean;
}

const LABELS: Record<AdsProvider, ProviderLabel> = {
  META: { provider: 'META', label: 'Meta', displayLabel: 'Meta', beta: false },
  TIKTOK: { provider: 'TIKTOK', label: 'TikTok', displayLabel: 'TikTok', beta: false },
  GOOGLE_ADS: { provider: 'GOOGLE_ADS', label: 'Google Ads', displayLabel: 'Google Ads (Beta)', beta: true },
};

export const providerLabel = (provider: AdsProvider): ProviderLabel => LABELS[provider];

/** Maps the first-party acquisition provider onto the ad channel that paid for it, or null when it is not an ad channel. */
export function adChannelOfAcquisition(provider: string | null): AdsProvider | null {
  if (provider === 'META' || provider === 'INSTAGRAM') return 'META';
  if (provider === 'TIKTOK') return 'TIKTOK';
  if (provider === 'GOOGLE') return 'GOOGLE_ADS';
  return null;
}

const AIMS: Array<[label: string, names: string[]]> = [
  ['Sales', ['OUTCOME_SALES', 'CONVERSIONS', 'PRODUCT_CATALOG_SALES', 'WEB_CONVERSIONS', 'PRODUCT_SALES', 'SHOP_PURCHASES']],
  ['Visits to the store', ['OUTCOME_TRAFFIC', 'LINK_CLICKS', 'TRAFFIC']],
  ['Being seen', ['OUTCOME_AWARENESS', 'BRAND_AWARENESS', 'REACH', 'RF_REACH']],
  ['Engagement', ['OUTCOME_ENGAGEMENT', 'POST_ENGAGEMENT', 'PAGE_LIKES', 'ENGAGEMENT', 'MESSAGES']],
  ['Video views', ['VIDEO_VIEWS']],
  ['Leads', ['OUTCOME_LEADS', 'LEAD_GENERATION']],
  ['App installs', ['OUTCOME_APP_PROMOTION', 'APP_INSTALLS', 'APP_INSTALL', 'APP_PROMOTION']],
  ['Google Search', ['SEARCH']],
  ['Google Shopping', ['SHOPPING']],
  ['Google Performance Max', ['PERFORMANCE_MAX']],
  ['Google Display', ['DISPLAY']],
  ['YouTube', ['VIDEO']],
  ['Google Demand Gen', ['DEMAND_GEN', 'DISCOVERY']],
];
const AIM_LABEL = new Map(AIMS.flatMap(([label, names]) => names.map((name) => [name, label] as const)));

/** What a campaign is for, in plain words: the objective Meta and TikTok send, or the campaign type of Google. A name not known here is shown as sent. */
export function campaignAimLabel(aim: string | null): string {
  if (!aim) return 'Not said by the platform';
  const words = aim.toLowerCase().replace(/^outcome_/, '').replaceAll('_', ' ');
  return AIM_LABEL.get(aim.toUpperCase()) ?? words.charAt(0).toUpperCase() + words.slice(1);
}
