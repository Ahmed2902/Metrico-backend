import { z } from 'zod';

const isoDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const money = z.number().finite().min(0).max(1_000_000);
const percent = z.number().finite().min(0).max(100);
const currency = z.string().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code').transform((v) => v.toUpperCase());

const rateFields = {
  deliveryFee: money.optional(),
  returnFee: money.optional(),
  codFlat: money.optional(),
  /** A percentage of the cash collected: 2.5 means 2.5%. */
  codPercent: percent.optional(),
};

const noBothCod = (value: { codFlat?: number | undefined; codPercent?: number | undefined }) => value.codFlat === undefined || value.codPercent === undefined;
const hasAny = (value: { deliveryFee?: number | undefined; returnFee?: number | undefined; codFlat?: number | undefined; codPercent?: number | undefined }) =>
  value.deliveryFee !== undefined || value.returnFee !== undefined || value.codFlat !== undefined || value.codPercent !== undefined;

export const courierRateCardInputSchema = z
  .object({
    currencyCode: currency.optional(),
    ...rateFields,
    regions: z
      .array(z.object({ regionKey: z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,4}$/, 'Use a region key such as EG-C'), ...rateFields }).refine(noBothCod, { message: 'A region has a flat COD fee or a percentage, not both' }).refine(hasAny, { message: 'A region needs at least one fee' }))
      .max(100)
      .optional(),
    effectiveFrom: isoDate.optional(),
  })
  .superRefine((value, ctx) => {
    if (!noBothCod(value)) ctx.addIssue({ code: 'custom', path: ['codPercent'], message: 'Use a flat COD fee or a percentage, not both' });
    const keys = (value.regions ?? []).map((r) => r.regionKey);
    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: ['regions'], message: 'A region can have only one row' });
    if (!hasAny(value) && keys.length === 0) ctx.addIssue({ code: 'custom', path: ['deliveryFee'], message: 'Enter at least one expected fee' });
  });
export type CourierRateCardInput = z.infer<typeof courierRateCardInputSchema>;

export const courierOverchargesQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
export type CourierOverchargesQuery = z.infer<typeof courierOverchargesQuerySchema>;
