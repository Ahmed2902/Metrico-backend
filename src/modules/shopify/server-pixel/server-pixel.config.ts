import { z } from 'zod';

export const SERVER_PIXEL_PUSH_PATH = '/v1/integrations/shopify/server-pixel/pubsub';
export const serverPixelBindingSchema = z
  .object({
    storeId: z.uuid(),
    installedAt: z.iso.datetime(),
    subscription: z
      .string()
      .regex(
        /^projects\/[a-z][a-z0-9-]{4,61}[a-z0-9]\/subscriptions\/[A-Za-z][A-Za-z0-9._~+%-]{2,254}$/,
      ),
    serviceAccountEmail: z
      .string()
      .regex(
        /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,61}[a-z0-9]\.iam\.gserviceaccount\.com$/,
      ),
    serviceAccountSubject: z.string().regex(/^\d{6,30}$/),
  })
  .strict();
export type ServerPixelBinding = z.infer<typeof serverPixelBindingSchema>;
export const serverPixelBindingsSchema = z
  .string()
  .default('[]')
  .transform((value, ctx) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Must be a JSON array of server-pixel bindings' });
      return z.NEVER;
    }
  })
  .pipe(z.array(serverPixelBindingSchema).max(100))
  .refine(
    (bindings) => new Set(bindings.map((b) => b.storeId)).size === bindings.length,
    'Each store must have exactly one binding',
  )
  .refine(
    (bindings) => new Set(bindings.map((b) => b.subscription)).size === bindings.length,
    'Each subscription must have exactly one store binding',
  )
  .refine(
    (bindings) =>
      new Set(bindings.map((b) => b.serviceAccountSubject)).size === bindings.length &&
      new Set(bindings.map((b) => b.serviceAccountEmail)).size === bindings.length,
    'Use a dedicated push service account for each store',
  );
