import { z } from 'zod';

/**
 * Advertising integrations supported by Metrico's normalized paid-media layer.
 * Keep this list as the single runtime source for ad-provider validation.
 */
export const ADVERTISING_PROVIDERS = ['META', 'TIKTOK'] as const;
export type AdProviderName = (typeof ADVERTISING_PROVIDERS)[number];

/**
 * Everything that records sync runs. Google Ads has its own connection module rather than an entry
 * in the normalized advertising registry above, but its syncs are listed alongside the others.
 */
export const INTEGRATION_PROVIDERS = ['SHOPIFY', ...ADVERTISING_PROVIDERS, 'GOOGLE_ADS'] as const;

export const syncRunQuerySchema = z.object({
  provider: z.enum(INTEGRATION_PROVIDERS).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type IntegrationProviderName = (typeof INTEGRATION_PROVIDERS)[number];
