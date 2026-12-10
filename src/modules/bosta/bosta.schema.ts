import { z } from 'zod';

/**
 * The webhook body Bosta documents (get-delivery-status-via-webhook). The page types `cod`, `state`,
 * `timeStamp`, `exceptionCode` and `numberOfAttempts` as numbers but its own example prints
 * `trackingNumber` as a number too, so identifiers accept either and become text.
 */
const text = z.union([z.string(), z.number()]).transform((v) => String(v));
const optionalNumber = z
  .union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)])
  .optional();

export const bostaWebhookSchema = z.looseObject({
  _id: text.pipe(z.string().min(1).max(200)),
  trackingNumber: text.pipe(z.string().min(1).max(200)).optional(),
  state: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().min(0)),
  type: z.string().max(100).optional(),
  cod: optionalNumber,
  timeStamp: z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().positive()),
  isConfirmedDelivery: z.boolean().optional(),
  deliveryPromiseDate: z.string().max(40).optional(),
  exceptionReason: z.string().max(500).optional(),
  exceptionCode: optionalNumber,
  businessReference: z.string().max(300).nullish(),
  numberOfAttempts: optionalNumber,
});

export type BostaWebhookPayload = z.infer<typeof bostaWebhookSchema>;

/** A Read Only key is what Metrico asks for; the key itself is opaque text to us. */
export const bostaConnectSchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(8, 'The API key looks too short')
    .max(500)
    .regex(/^[\x21-\x7e]+$/, 'The API key must not contain spaces or special characters'),
});

/** Months of past shipments to read. Optional; the default is 12 and the server caps it at 36. */
export const bostaHistoryImportSchema = z.object({ months: z.number().int().min(1).max(36).optional() }).default({});
