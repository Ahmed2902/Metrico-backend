import { z } from 'zod';

/** The longest payout delay a merchant can enter. The forecast reads the orders that can still be paid out, so it is bounded. */
export const MAX_PAYOUT_DELAY_DAYS = 60;

/** The database keeps six decimals: a longer number would come back different from what was sent. */
const sixDecimals = (v: number) => Math.round(v * 1e6) / 1e6;
const delay = z.number().int().min(0).max(MAX_PAYOUT_DELAY_DAYS).nullable();
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date such as 2026-03-15')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date')
  .refine((v) => v >= '2000-01-01', 'Use a date from 2000 on');

/** Any subset of the settings. Null clears one; a setting left out stays as it is. */
export const cashSettingsSchema = z
  .object({ codPayoutDelayDays: delay, cardPayoutDelayDays: delay, lowCashLevel: z.number().min(0).max(1_000_000_000).transform(sixDecimals).nullable() })
  .partial()
  .strict();
export type CashSettingsInput = z.infer<typeof cashSettingsSchema>;

/** A negative amount is an overdraft. */
export const cashBalanceSchema = z
  .object({ amount: z.number().min(-1_000_000_000).max(1_000_000_000).transform(sixDecimals), asOfDate: date, note: z.string().trim().max(500).nullable().default(null) })
  .strict();
export type CashBalanceInput = z.infer<typeof cashBalanceSchema>;

export const cashForecastQuerySchema = z.object({
  weeks: z.coerce.number().int().min(4).max(13).default(13),
  includeSuggested: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  adSpendChangePercent: z.coerce.number().min(-100).max(200).default(0),
});
export type CashForecastQuery = z.infer<typeof cashForecastQuerySchema>;
