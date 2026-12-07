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
