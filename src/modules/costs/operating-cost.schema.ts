import { z } from 'zod';

const money = z.number().finite().min(0).max(1_000_000_000);
const currency = z.string().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code').transform((v) => v.toUpperCase());
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-03');
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date such as 2026-03-15')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date');
const category = z.enum(['OPERATIONS', 'MARKETING', 'OTHER']);

export const fixedCostCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    category: category.default('OPERATIONS'),
    amount: money,
    currencyCode: currency.optional(),
    startMonth: month,
    endMonth: month.optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((v) => !v.endMonth || v.endMonth >= v.startMonth, { path: ['endMonth'], message: 'The end month must not be before the start month' });
export type FixedCostCreateInput = z.infer<typeof fixedCostCreateSchema>;

/** A change from `fromMonth` on: the earlier months keep what they had. */
export const fixedCostChangeSchema = z
  .object({
    fromMonth: month,
    amount: money.optional(),
    currencyCode: currency.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.amount !== undefined || v.currencyCode !== undefined || v.name !== undefined || v.notes !== undefined, { message: 'Nothing to change' });
export type FixedCostChangeInput = z.infer<typeof fixedCostChangeSchema>;

/** `lastMonth` is the last month charged. */
export const fixedCostEndSchema = z.object({ lastMonth: month });

export const oneOffCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  category: category.default('OTHER'),
  amount: money,
  currencyCode: currency.optional(),
  expenseDate: date,
  notes: z.string().trim().max(500).optional(),
});
export type OneOffCreateInput = z.infer<typeof oneOffCreateSchema>;

export const costKeyParamsSchema = z.object({ costKey: z.uuid() });
export const expenseIdParamsSchema = z.object({ id: z.uuid() });
