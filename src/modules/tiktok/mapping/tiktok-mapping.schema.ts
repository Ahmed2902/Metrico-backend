import { z } from 'zod';

export const tiktokMappingAdParamsSchema = z.object({ adId: z.string().min(1) });

export const tiktokManualAdMappingSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
});

export const tiktokMappingCatalogItemParamsSchema = z.object({
  catalogItemId: z.string().uuid(),
});

export const tiktokManualCatalogMappingSchema = z.object({
  variantId: z.string().uuid(),
});

const targetProduct = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
});
const publicLandingPage = z
  .string()
  .url()
  .max(2048)
  .refine((value) => {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  }, 'Use an HTTP or HTTPS page URL without credentials');
export const tiktokManualAdTargetSchema = z.discriminatedUnion('targetType', [
  z.object({ targetType: z.literal('SINGLE_PRODUCT'), products: z.array(targetProduct).length(1) }),
  z.object({
    targetType: z.literal('MULTI_PRODUCT'),
    products: z.array(targetProduct).min(2).max(50),
  }),
  z.object({
    targetType: z.literal('LANDING_PAGE'),
    landingPageUrl: publicLandingPage,
    products: z.array(targetProduct).max(0).optional(),
  }),
]);
export type TikTokManualAdTarget = z.infer<typeof tiktokManualAdTargetSchema>;
