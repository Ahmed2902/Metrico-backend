import { z } from 'zod';

const decimal = z
  .union([z.string(), z.number().finite()])
  .transform(String)
  .pipe(
    z
      .string()
      .regex(
        /^\d{1,12}(?:\.\d{1,6})?$/,
        'Use a nonnegative decimal with at most six decimal places',
      ),
  );
const count = z
  .union([z.string(), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,15}$/, 'Use a nonnegative whole number'));
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(v + 'T00:00:00.000Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'Use a real calendar date');

// One complete account/day snapshot, without breakdowns or customer-level data. Strict parsing
// rejects campaign/ad rows, currencies inferred from Shopify, and accidental credentials/PII.
export const metaDailySchema = z
  .object({
    version: z.literal(1),
    level: z.literal('account'),
    account_id: z
      .string()
      .regex(/^(?:act_)?\d{1,30}$/)
      .transform((v) => v.replace(/^act_/, '')),
    account_name: z.string().trim().min(1).max(200),
    account_currency: z.string().regex(/^[A-Z]{3}$/),
    date_start: date,
    date_stop: date,
    spend: decimal,
    impressions: count,
    clicks: count,
    observed_at: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.date_start !== v.date_stop)
      ctx.addIssue({
        code: 'custom',
        path: ['date_stop'],
        message:
          'Daily snapshots require matching start and stop dates. Set Make Time increment to 1.',
      });
  });

export type MetaDailyInput = z.infer<typeof metaDailySchema>;

export function validateImportTime(input: MetaDailyInput, now = new Date()) {
  const age = now.getTime() - input.observed_at.getTime();
  if (age < -5 * 60_000 || age > 7 * 86_400_000) {
    return 'observed_at must be within the past seven days and no more than five minutes in the future.';
  }
  const report = new Date(input.date_start + 'T00:00:00Z').getTime();
  if (report > now.getTime() + 86_400_000 || report < now.getTime() - 730 * 86_400_000) {
    return 'Report dates must be within the last two years and cannot be in the future.';
  }
  return null;
}
