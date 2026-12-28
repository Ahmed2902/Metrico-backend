/** A salary typed once (AHM-330, docs/EXPENSES.md "Salaries"). Pure: no database, no clock. */
import { z } from 'zod';

import { dayOfMonth } from './expense-schedule.js';
import { addMonths, monthOf } from './operating-costs.js';

export const SALARY_PARTS = ['PAY', 'INCOME_TAX', 'EMPLOYEE_INSURANCE', 'COMPANY_INSURANCE'] as const;
export type SalaryPart = (typeof SALARY_PARTS)[number];

/** Social insurance rates of a country. A suggestion the merchant can change: the law, not Metrico, sets them. */
export const INSURANCE_RATES = {
  EGP: { country: 'EG', year: 2026, employeePercent: 11, companyPercent: 18.75, lowestWage: 2700, highestWage: 16_700 },
} as const;

const money = z.number().finite().min(0).max(1_000_000_000);
const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-03');
const currency = z.string().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code').transform((v) => v.toUpperCase());
const schedule = z.object({ payDay: z.number().int().min(1).max(31), coversMonth: z.enum(['SAME', 'BEFORE']) }).strict();
/** 0: there is none. Null: not known, so it is not in any total and the answer says so. */
const amounts = { gross: money.positive(), incomeTax: money.nullable(), employeeInsurance: money.nullable(), companyInsurance: money.nullable() };

const fields = z
  .object({
    name: z.string().trim().min(1).max(60),
    ...amounts,
    currencyCode: currency.optional(),
    departmentId: z.uuid().nullable(),
    paidTo: z.string().trim().max(120).nullable().transform((v) => v || null),
    /** Anything to remember about it. Kept on the pay, where `PATCH /costs/expenses/:id` changes it. */
    notes: z.string().trim().max(500).nullable().transform((v) => v || null).default(null),
    /** The first and the last month that is worked. */
    fromMonth: month,
    lastMonth: month.nullable(),
    pay: schedule,
    /** Tax and insurance of a month are usually paid in the month after it. */
    tax: schedule.default({ payDay: 15, coversMonth: 'BEFORE' }),
    insurance: schedule.default({ payDay: 15, coversMonth: 'BEFORE' }),
    trackPayments: z.boolean(),
  })
  .strict();
const check = <T extends z.ZodType<z.infer<typeof fields>>>(schema: T) => schema.refine((v) => v.lastMonth === null || v.lastMonth >= v.fromMonth, { path: ['lastMonth'], message: 'The last month is before the first' });
export const salaryPreviewSchema = check(fields);
export const salaryCreateSchema = check(fields.extend({ clientRequestId: z.uuid().optional() }));
export type SalaryInput = z.infer<typeof fields>;
export type SalaryCreateInput = SalaryInput & { clientRequestId?: string | undefined };
export const salaryChangeSchema = z.object({ fromMonth: month, ...amounts, tax: schedule.optional(), insurance: schedule.optional() }).strict();
export type SalaryChangeInput = z.infer<typeof salaryChangeSchema>;
export const salaryEndSchema = z.object({ lastMonth: month }).strict();
export const insuranceQuerySchema = z
  .object({ wage: z.coerce.number().finite().positive().max(1_000_000_000), currencyCode: currency.optional(), employeePercent: z.coerce.number().min(0).max(100).optional(), companyPercent: z.coerce.number().min(0).max(100).optional() })
  .strict();
export type InsuranceQuery = z.infer<typeof insuranceQuerySchema>;

export type SalaryAmounts = Pick<SalaryInput, 'gross' | 'incomeTax' | 'employeeInsurance' | 'companyInsurance'>;
/** What each part costs a month. The parts paid out of the salary add up to the gross; the company's share comes on top. */
export function salaryParts(input: SalaryAmounts, unit: number): { parts: Record<SalaryPart, number>; total: number; notEntered: SalaryPart[]; /** Said to be none. */ none: SalaryPart[] } {
  const which = (value: 0 | null): SalaryPart[] => [...(input.incomeTax === value ? ['INCOME_TAX' as const] : []), ...(input.employeeInsurance === value ? ['EMPLOYEE_INSURANCE' as const] : []), ...(input.companyInsurance === value ? ['COMPANY_INSURANCE' as const] : [])];
  const minor = (value: number | null) => Math.round((value ?? 0) * unit);
  const [gross, tax, employee, company] = [minor(input.gross), minor(input.incomeTax), minor(input.employeeInsurance), minor(input.companyInsurance)];
  return {
    parts: { PAY: (gross - tax - employee) / unit, INCOME_TAX: tax / unit, EMPLOYEE_INSURANCE: employee / unit, COMPANY_INSURANCE: company / unit },
    total: (gross + company) / unit,
    notEntered: which(null), none: which(0),
  };
}

/** The insurance on a wage, within the lowest and highest wage that is insured. Null without rates for the currency and none given. */
export function insuranceOn(query: { wage: number; employeePercent?: number | undefined; companyPercent?: number | undefined }, currencyCode: string, unit: number, today: string) {
  const known = currencyCode in INSURANCE_RATES ? INSURANCE_RATES[currencyCode as keyof typeof INSURANCE_RATES] : null;
  const employeePercent = query.employeePercent ?? known?.employeePercent;
  const companyPercent = query.companyPercent ?? known?.companyPercent;
  if (employeePercent === undefined || companyPercent === undefined) return null;
  const insuredWage = known ? Math.min(Math.max(query.wage, known.lowestWage), known.highestWage) : query.wage;
  const share = (percent: number) => Math.round((insuredWage * percent * unit) / 100) / unit;
  return {
    currency: currencyCode, insuredWage, employeePercent, companyPercent, employeeInsurance: share(employeePercent), companyInsurance: share(companyPercent),
    rates: known && { ...known, /** The limits change every January. */ outOfDate: Number(today.slice(0, 4)) !== known.year },
  };
}

/** A part paid in the month after the one it covers starts a month later, so its first payment covers the first month worked. */
const shift = (month: string, coversMonth: 'SAME' | 'BEFORE') => (coversMonth === 'BEFORE' ? addMonths(month, 1) : month);
export const startOfPart = (fromMonth: string, coversMonth: 'SAME' | 'BEFORE') => `${shift(fromMonth, coversMonth)}-01`;
export const endOfPart = (lastMonth: string, coversMonth: 'SAME' | 'BEFORE') => dayOfMonth(shift(lastMonth, coversMonth), 31);
export const monthOfEnd = (endDate: string, coversMonth: 'SAME' | 'BEFORE') => addMonths(monthOf(endDate), coversMonth === 'BEFORE' ? -1 : 0);

const LABEL: Record<SalaryPart, string> = { PAY: '', INCOME_TAX: ', income tax', EMPLOYEE_INSURANCE: ', insurance (employee)', COMPANY_INSURANCE: ', insurance (company)' };
export const partName = (name: string, part: SalaryPart) => `${name}${LABEL[part]}`;
