import { z } from 'zod';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date such as 2026-03-15')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date');

export const stockLossCreateSchema = z
  .object({
    clientRequestId: z.uuid().optional(),
    /** The day it was lost or found damaged, in the store's calendar. */
    date,
    variantId: z.uuid(),
    units: z.number().int().min(1).max(1_000_000),
    reason: z.enum(['LOST', 'DAMAGED']),
    /** What one piece cost, only when the merchant wants another figure than the product cost of that day. */
    unitCost: z.number().finite().min(0).max(1_000_000_000).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type StockLossCreateInput = z.infer<typeof stockLossCreateSchema>;
