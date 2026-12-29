import { z } from 'zod';

import { DEFAULT_COVER_DAYS } from '../../lib/suggested-units.js';
import { type ExtraCosts, BALANCE_DUE, PAYMENT_LABELS, PURCHASE_STATUSES, purchaseTotal } from './purchase.model.js';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date such as 2026-03-15')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date')
  .refine((v) => v >= '2000-01-01' && v <= '2100-12-31', 'Use a date from 2000 to 2100');
/** The database keeps six decimals: a longer number would come back different from what was sent. */
const money = z.number().finite().min(0).max(1_000_000_000).transform((v) => Math.round(v * 1e6) / 1e6);
const supplierName = z.string().trim().min(1).max(120).transform((v) => v.replace(/\s+/g, ' '));

export const buyingPlanQuerySchema = z.object({ coverDays: z.coerce.number().int().min(7).max(120).default(DEFAULT_COVER_DAYS) });

export const supplierTermsSchema = z
  .object({
    supplierName,
    depositPercent: z.number().min(0).max(100).transform((v) => Math.round(v * 100) / 100),
    balanceDue: z.enum(BALANCE_DUE),
    balanceDays: z.number().int().min(0).max(365).nullable().default(null),
  })
  .strict()
  .refine((v) => v.balanceDue !== 'DAYS_AFTER_ARRIVAL' || v.balanceDays !== null, { path: ['balanceDays'], message: 'Give the number of days after arrival' })
  .transform((v) => (v.balanceDue === 'DAYS_AFTER_ARRIVAL' ? v : { ...v, balanceDays: null }));
export type SupplierTermsInput = z.infer<typeof supplierTermsSchema>;

const line = z.object({ variantId: z.uuid().nullable(), title: z.string().trim().min(1).max(200), units: z.number().int().min(1).max(1_000_000), unitCost: money.nullable() }).strict();
const payment = z.object({ label: z.enum(PAYMENT_LABELS), dueDate: date.nullable(), amount: money }).strict();

const fields = {
  supplierName: supplierName.nullable(),
  orderDate: date,
  expectedArrivalDate: date.nullable(),
  notes: z.string().trim().max(1000).nullable(),
  /** The VAT on the invoice (docs/VAT.md). Null: not said. Left out of an edit: unchanged. */
  vatAmount: money.nullable().optional(),
  /** Freight and customs, on top of the goods. Null: not said. Left out of an edit: unchanged. */
  freightAmount: money.nullable().optional(),
  customsAmount: money.nullable().optional(),
  lines: z.array(line).min(1).max(200),
};
const arrivalAfterOrder = (v: { orderDate: string; expectedArrivalDate: string | null }) => v.expectedArrivalDate === null || v.expectedArrivalDate >= v.orderDate;
/** Far above any real order, and far below where cents are lost. */
export const MAX_PURCHASE_TOTAL = 1e12;
// Lines without a cost are left out: the known part alone must fit.
const totalWithinLimit = (v: { lines: Array<{ units: number; unitCost: number | null }> } & ExtraCosts) => purchaseTotal(v.lines.filter((l) => l.unitCost !== null), v)! <= MAX_PURCHASE_TOTAL;
const totalMessage = { path: ['lines'], message: 'The total of the purchase is too large' };
const arrivalMessage = { path: ['expectedArrivalDate'], message: 'The arrival date must not be before the order date' };

export const purchaseCreateSchema = z
  .object({
    ...fields,
    clientRequestId: z.uuid().optional(),
    /** RECEIVED: bought and here already, in one step. It arrived on `receivedDate`, or on the order date when that is left out. */
    status: z.enum(['PLANNED', 'ORDERED', 'RECEIVED']),
    receivedDate: date.optional(),
    /** `paidDate`: it is paid already. */
    payments: z.array(payment.extend({ paidDate: date.nullable().optional() })).max(50).optional(),
  })
  .strict()
  .refine((v) => v.receivedDate === undefined || v.status === 'RECEIVED', { path: ['receivedDate'], message: 'Only a received purchase has a received date' })
  .refine(arrivalAfterOrder, arrivalMessage)
  .refine(totalWithinLimit, totalMessage);
export type PurchaseCreateInput = z.infer<typeof purchaseCreateSchema>;

const paymentList = z.array(payment.extend({ id: z.uuid().optional() })).max(50);
/** The payments alone: the full list, known ones with their id. Empty means there is nothing to pay. */
export const purchasePaymentsSchema = z.object({ payments: paymentList }).strict();
export type PurchasePaymentsInput = z.infer<typeof purchasePaymentsSchema>;

/** The whole purchase again, without its status. `payments` left out keeps them; sent, it is the full list, known ones with their id. */
export const purchaseUpdateSchema = z
  .object({ ...fields, payments: paymentList.optional() })
  .strict()
  .refine(arrivalAfterOrder, arrivalMessage)
  .refine(totalWithinLimit, totalMessage);
export type PurchaseUpdateInput = z.infer<typeof purchaseUpdateSchema>;

export const purchaseStatusSchema = z.object({ status: z.enum(PURCHASE_STATUSES), date: date.optional() }).strict();
export type PurchaseStatusInput = z.infer<typeof purchaseStatusSchema>;
export const paymentPaidSchema = z.object({ paidDate: date.nullable() }).strict();
export const purchaseNotesSchema = z.object({ notes: fields.notes }).strict();
export const purchaseVatSchema = z.object({ vatAmount: money.nullable() }).strict();
/** What the order cost, also once it has arrived: freight bills often come later. A price is given by the place of its line, from 0. */
export const purchaseCostsSchema = z
  .object({ freightAmount: money.nullable().optional(), customsAmount: money.nullable().optional(), prices: z.array(z.object({ line: z.number().int().min(0).max(199), unitCost: money.nullable() }).strict()).max(200).optional() })
  .strict()
  .refine((v) => v.freightAmount !== undefined || v.customsAmount !== undefined || (v.prices?.length ?? 0) > 0, 'Say what changes')
  .refine((v) => new Set(v.prices?.map((p) => p.line)).size === (v.prices?.length ?? 0), { path: ['prices'], message: 'A line is there twice' });
export type PurchaseCostsInput = z.infer<typeof purchaseCostsSchema>;
export const purchaseParamsSchema = z.object({ id: z.uuid() });
export const purchasePaymentParamsSchema = z.object({ id: z.uuid(), paymentId: z.uuid() });
export const purchaseListQuerySchema = z.object({ status: z.enum(PURCHASE_STATUSES).optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) });
export type PurchaseListQuery = z.infer<typeof purchaseListQuerySchema>;
