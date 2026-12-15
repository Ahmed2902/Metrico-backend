import { z } from 'zod';

const isoDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const money = z.number().finite().min(0).max(1_000_000_000);
const currency = z.string().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code').transform((v) => v.toUpperCase());

export const cogsOverrideInputSchema = z.object({
  scopeType: z.enum(['PRODUCT', 'VARIANT']),
  scopeId: z.uuid(),
  amount: money,
  currencyCode: currency.optional(),
  effectiveFrom: isoDate.optional(),
  note: z.string().trim().max(500).optional(),
});
export type CogsOverrideInput = z.infer<typeof cogsOverrideInputSchema>;

export const cogsOverrideQuerySchema = z.object({
  scopeType: z.enum(['PRODUCT', 'VARIANT']).optional(),
  scopeId: z.uuid().optional(),
});

const itemFields = {
  name: z.string().trim().min(1).max(80),
  category: z.enum(['COGS', 'SHIPPING', 'PAYMENT_FEES', 'MARKETING', 'OPERATIONS', 'OTHER']),
  basis: z.enum(['PER_UNIT', 'PER_ORDER', 'PERCENT_OF_REVENUE']),
  amount: money,
  currencyCode: currency.optional(),
  scopeType: z.enum(['ALL_PRODUCTS', 'COLLECTION', 'PRODUCT', 'VARIANT']).default('ALL_PRODUCTS'),
  scopeId: z.uuid().optional(),
  effectiveFrom: isoDate.optional(),
  effectiveUntil: isoDate.optional(),
  notes: z.string().trim().max(500).optional(),
};

/** Shape checks that do not need the database: a percentage is 0..100, a scope other than all products names its target. */
function refineItem(value: { basis: string; amount: number; scopeType: string; scopeId?: string; effectiveFrom?: Date; effectiveUntil?: Date }, ctx: z.RefinementCtx) {
  if (value.basis === 'PERCENT_OF_REVENUE' && value.amount > 100)
    ctx.addIssue({ code: 'custom', path: ['amount'], message: 'A percentage is between 0 and 100' });
  if (value.scopeType === 'ALL_PRODUCTS' && value.scopeId)
    ctx.addIssue({ code: 'custom', path: ['scopeId'], message: 'All products has no scope id' });
  if (value.scopeType !== 'ALL_PRODUCTS' && !value.scopeId)
    ctx.addIssue({ code: 'custom', path: ['scopeId'], message: 'This scope needs the id of the collection, product or variant' });
  if (value.effectiveFrom && value.effectiveUntil && value.effectiveUntil <= value.effectiveFrom)
    ctx.addIssue({ code: 'custom', path: ['effectiveUntil'], message: 'The end must be after the start' });
}

export const costItemCreateSchema = z.object(itemFields).superRefine(refineItem);
export type CostItemCreateInput = z.infer<typeof costItemCreateSchema>;

/** A new version of an item: any field may change, the item's name, scope and category stay. */
export const costItemVersionSchema = z
  .object({
    basis: itemFields.basis.optional(),
    amount: itemFields.amount.optional(),
    currencyCode: itemFields.currencyCode,
    effectiveFrom: isoDate.optional(),
    notes: itemFields.notes,
  })
  .refine((v) => v.basis !== undefined || v.amount !== undefined || v.currencyCode !== undefined || v.notes !== undefined, {
    message: 'Nothing to change',
  });
export type CostItemVersionInput = z.infer<typeof costItemVersionSchema>;

export const endSchema = z.object({ effectiveUntil: isoDate.optional() });
export const itemKeyParamsSchema = z.object({ itemKey: z.uuid() });
export const idParamsSchema = z.object({ id: z.uuid() });
export const orderParamsSchema = z.object({ orderId: z.uuid() });

export const variantCostListQuerySchema = z.object({
  onlyMissing: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Either an explicit list of variants, or "everything the filter matches" (the whole filtered list, not just the page). */
export const bulkPercentInputSchema = z
  .object({
    variantIds: z.array(z.uuid()).min(1).max(2000).optional(),
    filter: z.object({ onlyMissing: z.boolean().default(false), search: z.string().trim().max(100).optional() }).optional(),
    percent: z.number().finite().gt(0).max(100),
    replaceExisting: z.boolean().default(false),
  })
  .refine((v) => Boolean(v.variantIds) !== Boolean(v.filter), { message: 'Give either variantIds or a filter' });
export type BulkPercentInput = z.infer<typeof bulkPercentInputSchema>;

export const batchParamsSchema = z.object({ batchId: z.uuid() });
