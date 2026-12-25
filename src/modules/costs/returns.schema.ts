import { z } from 'zod';

import { analyticsRangeQuerySchema } from '../analytics-core/index.js';

const isoDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const currency = z.string().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code').transform((v) => v.toUpperCase());
const component = z.enum(['OUTBOUND_SHIPPING_RETAINED', 'RETURN_SHIPPING', 'HANDLING', 'RESTOCKING', 'INSPECTION', 'PACKAGING']);

export const inspectionInputSchema = z.object({
  condition: z.enum(['RECOVERABLE', 'LOST']),
  note: z.string().trim().max(500).optional(),
});
export type InspectionInput = z.infer<typeof inspectionInputSchema>;

/** A cost the merchant entered by hand. It needs a reference (an invoice, receipt or courier note) to count as evidence. */
export const returnCostInputSchema = z
  .object({
    component,
    amount: z.number().finite().min(-1_000_000).max(1_000_000),
    currencyCode: currency.optional(),
    reference: z.string().trim().min(1, 'A reference is required: an invoice, receipt or courier note').max(200),
    eventId: z.string().trim().min(1).max(120).optional(),
    incurredAt: isoDate.optional(),
    /** Defaults to now. Send `confirmed: false` to record it as pending. */
    confirmed: z.boolean().default(true),
    confirmedAt: isoDate.optional(),
    attachedTo: z.string().trim().min(1).max(120).optional(),
    allocation: z.record(z.string().min(1).max(120), z.number().finite()).optional(),
    reverses: z.string().trim().min(1).max(120).optional(),
    corrects: z.string().trim().min(1).max(120).optional(),
  })
  .refine((v) => v.amount >= 0 || v.reverses !== undefined, { path: ['amount'], message: 'A negative amount must say which event it reverses' });
export type ReturnCostInput = z.infer<typeof returnCostInputSchema>;

/** A courier charge, handed over by the courier sync (project 08). No HTTP route accepts this. */
export interface CourierReturnChargeInput {
  orderId: string;
  eventId: string;
  component: z.infer<typeof component>;
  amount: number;
  currencyCode: string;
  reference: string;
  incurredAt?: Date;
  confirmedAt?: Date | null;
  attachedTo?: string;
  allocation?: Record<string, number>;
  reverses?: string;
  corrects?: string;
}

/** Without `from` and `to` the list holds every open return of the store, whenever the order was placed. */
export const openReturnsQuerySchema = analyticsRangeQuerySchema.and(
  z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }),
);
export type OpenReturnsQuery = Pick<z.infer<typeof openReturnsQuerySchema>, 'from' | 'to' | 'page' | 'limit'>;

export const returnSettingSchema = z.object({ backInStockUnlessLost: z.boolean() }).strict();

export const orderIdParamsSchema = z.object({ orderId: z.uuid() });
