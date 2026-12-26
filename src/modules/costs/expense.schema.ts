import { z } from 'zod';

import { REPEATS, hasPayDay } from './expense-schedule.js';

const amount = z.number().finite().positive().max(1_000_000_000);
const currency = z.string().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code').transform((v) => v.toUpperCase());
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date such as 2026-03-15')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date')
  .refine((v) => v >= '2000-01-01' && v <= '2100-12-31', 'Use a date from 2000 to 2100');
const payDay = z.number().int().min(1).max(31);
const name = z.string().trim().min(1).max(80);
const paidTo = z.string().trim().max(120).nullable().transform((v) => v || null);
const notes = z.string().trim().max(500).nullable().transform((v) => v || null);
/** The VAT rate on the bill (docs/VAT.md), inside the amount unless `vatOnTop`. 0: no VAT on it. Null: not said. */
const vatPercent = z.number().finite().min(0).max(100).transform((v) => Math.round(v * 100) / 100).nullable();
const groupName = z.string().trim().min(1).max(60).transform((v) => v.replace(/\s+/g, ' '));

const fields = z
  .object({
    name,
    kind: z.enum(['EXPENSE', 'CASH_ONLY']),
    amount,
    currencyCode: currency.optional(),
    groupId: z.uuid().nullable(),
    departmentId: z.uuid().nullable(),
    paidTo,
    notes,
    repeat: z.enum(REPEATS),
    payDay: payDay.nullable(),
    coversMonth: z.enum(['SAME', 'BEFORE']),
    startDate: date,
    endDate: date.nullable(),
    trackPayments: z.boolean(),
    vatPercent: vatPercent.optional(),
    vatOnTop: z.boolean().optional(),
  })
  .strict();
const check = <T extends z.ZodType<z.infer<typeof fields>>>(schema: T) =>
  schema
    .refine((v) => v.kind === 'CASH_ONLY' || v.groupId !== null, { path: ['groupId'], message: 'An expense needs a group' })
    .refine((v) => hasPayDay(v.repeat) === (v.payDay !== null), { path: ['payDay'], message: 'Give a payment day for a monthly, quarterly or yearly expense, and only for those' })
    .refine((v) => v.coversMonth === 'SAME' || (v.repeat === 'MONTHLY' && v.kind === 'EXPENSE'), { path: ['coversMonth'], message: 'Only a monthly expense can cover the month before its payment' })
    .refine((v) => v.endDate === null || v.endDate >= v.startDate, { path: ['endDate'], message: 'The end must not be before the start' })
    .refine((v) => v.endDate === null || v.repeat !== 'ONCE', { path: ['endDate'], message: 'An expense that is paid once has no end' });

export const expensePreviewSchema = check(fields);
export type ExpenseInput = z.infer<typeof expensePreviewSchema>;
export const expenseCreateSchema = check(fields.extend({ clientRequestId: z.uuid().optional() }));
export type ExpenseCreateInput = ExpenseInput & { clientRequestId?: string | undefined };

const something = (v: object) => Object.values(v).some((x) => x !== undefined);
export const expensePatchSchema = z.object({ name: name.optional(), paidTo: paidTo.optional(), notes: notes.optional(), trackPayments: z.boolean().optional(), vatPercent: vatPercent.optional(), vatOnTop: z.boolean().optional() }).strict().refine(something, { message: 'Nothing to change' });
export type ExpensePatchInput = z.infer<typeof expensePatchSchema>;
export const expenseChangeSchema = z
  .object({ fromDate: date, amount: amount.optional(), currencyCode: currency.optional(), payDay: payDay.optional(), groupId: z.uuid().optional(), departmentId: z.uuid().nullable().optional() })
  .strict()
  .refine(({ fromDate: _fromDate, ...rest }) => something(rest), { message: 'Nothing to change' });
export type ExpenseChangeInput = z.infer<typeof expenseChangeSchema>;
export const expenseEndSchema = z.object({ endDate: date }).strict();

const page = { page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) };
export const expenseListQuerySchema = z.object({ state: z.enum(['ACTIVE', 'ENDED', 'REMOVED']).optional(), kind: z.enum(['EXPENSE', 'CASH_ONLY']).optional(), groupId: z.uuid().optional(), departmentId: z.uuid().optional(), ...page });
export type ExpenseListQuery = z.infer<typeof expenseListQuerySchema>;

export const MAX_PAYMENT_RANGE_DAYS = 366;
const daysIn = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
export const paymentListQuerySchema = z
  .object({ from: date.optional(), to: date.optional(), status: z.enum(['LATE', 'DUE_SOON', 'UPCOMING', 'PAID', 'SKIPPED']).optional(), expenseId: z.uuid().optional(), ...page })
  .refine((v) => (v.from === undefined && v.to === undefined ? v.status === 'LATE' : v.from !== undefined && v.to !== undefined), { path: ['from'], message: 'Give both from and to. Only status=LATE works without them' })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'to must not be before from' })
  .refine((v) => !v.from || !v.to || daysIn(v.from, v.to) <= MAX_PAYMENT_RANGE_DAYS, { path: ['to'], message: `At most ${MAX_PAYMENT_RANGE_DAYS} days` });
export type PaymentListQuery = z.infer<typeof paymentListQuerySchema>;

export const paymentChangeSchema = z.union([z.object({ amount }).strict(), z.object({ skipped: z.literal(true) }).strict(), z.object({ reset: z.literal(true) }).strict()]);
export type PaymentChangeInput = z.infer<typeof paymentChangeSchema>;
export const expensePaidSchema = z
  .object({ paidDate: date.nullable(), amount: amount.optional() })
  .strict()
  .refine((v) => v.paidDate !== null || v.amount === undefined, { path: ['amount'], message: 'There is no amount when "paid" is undone' });
export type ExpensePaidInput = z.infer<typeof expensePaidSchema>;
export const monthQuerySchema = z.object({ month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-03') });

export const groupCreateSchema = z.object({ name: groupName, category: z.enum(['OPERATIONS', 'MARKETING', 'OTHER']) }).strict();
export type GroupCreateInput = z.infer<typeof groupCreateSchema>;
export const departmentCreateSchema = z.object({ name: groupName }).strict();
export const labelPatchSchema = z.object({ name: groupName.optional(), archived: z.boolean().optional() }).strict().refine(something, { message: 'Nothing to change' });
export type LabelPatchInput = z.infer<typeof labelPatchSchema>;
export const paymentDaySchema = z.object({ payDay, groupId: z.uuid(), departmentId: z.uuid().nullable(), trackPayments: z.boolean() }).strict();
export type PaymentDayInput = z.infer<typeof paymentDaySchema>;

export const expenseParamsSchema = z.object({ id: z.uuid() });
export const expensePaymentParamsSchema = z.object({ id: z.uuid(), periodStart: date });
