const NAMES: Record<string, string> = { META: 'Meta', TIKTOK: 'TikTok', GOOGLE_ADS: 'Google Ads', SHOPIFY: 'Shopify', BOSTA: 'Bosta', PAYMOB: 'Paymob', KASHIER: 'Kashier' };

/** A provider's name as people write it, for sentences a merchant reads. An unknown code is shown as it is. */
export const providerName = (provider: string): string => NAMES[provider] ?? provider;
