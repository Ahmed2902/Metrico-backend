import { z } from 'zod';

import type { ShipmentStatus } from '../../generated/prisma/client.js';

/** Bosta bills a parcel once it ended in one of these. Its fee can change until then. */
export const FINISHED: ShipmentStatus[] = ['DELIVERED', 'DELIVERY_FAILED', 'RETURNED'];

/** Bosta works in Egypt and Saudi Arabia, and names no currency in any answer. */
export const BOSTA_CURRENCIES = ['EGP', 'SAR'] as const;

/**
 * The currency of Bosta's fees and of the cash it collects: what the merchant said, or the store currency when that is one Bosta works
 * in. Anything else stays unknown.
 */
export function bostaCurrency(connection: { feeCurrencyCode: string | null; store: { currencyCode: string } }): string | null {
  const own = connection.store.currencyCode;
  return connection.feeCurrencyCode ?? ((BOSTA_CURRENCIES as readonly string[]).includes(own) ? own : null);
}

/** What the merchant reads once from a Bosta invoice. Null: not said. */
export const bostaFeeSettingsSchema = z
  .object({
    vat: z.enum(['NONE', 'INSIDE', 'ON_TOP']).nullable(),
    vatPercent: z.number().positive().max(100).multipleOf(0.01).nullable().default(null),
    codFeeIncluded: z.boolean().nullable(),
    currencyCode: z.enum(BOSTA_CURRENCIES).nullable().default(null),
  })
  .strict()
  .refine((v) => (v.vat === 'INSIDE' || v.vat === 'ON_TOP') === (v.vatPercent !== null), { path: ['vatPercent'], message: 'Give the VAT percent when there is VAT, and leave it out when there is none' });
export type BostaFeeSettings = z.infer<typeof bostaFeeSettingsSchema>;
