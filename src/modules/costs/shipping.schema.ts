import { z } from 'zod';

const isoDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const money = z.number().finite().min(0).max(1_000_000_000);
const currency = z.string().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code').transform((v) => v.toUpperCase());

export const shippingSettingInputSchema = z
  .object({
    source: z.enum(['COURIER', 'SHOPIFY_SHIPPING_CHARGE', 'MERCHANT_RULE']),
    /** MERCHANT_RULE: the flat cost per order, or the fallback for a region without its own rate. */
    defaultAmount: money.optional(),
    currencyCode: currency.optional(),
    rates: z
      .array(z.object({ regionKey: z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,4}$/, 'Use a region key such as EG-C'), amount: money }))
      .max(100)
      .optional(),
    effectiveFrom: isoDate.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.source !== 'MERCHANT_RULE') {
      if (value.defaultAmount !== undefined || value.rates !== undefined || value.currencyCode !== undefined)
        ctx.addIssue({ code: 'custom', path: ['source'], message: 'Amounts and rates apply only to a merchant rule' });
      return;
    }
    if (value.defaultAmount === undefined)
      ctx.addIssue({ code: 'custom', path: ['defaultAmount'], message: 'A merchant rule needs a flat or default amount' });
    const keys = (value.rates ?? []).map((r) => r.regionKey);
    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: ['rates'], message: 'A region can have only one rate' });
  });
export type ShippingSettingInput = z.infer<typeof shippingSettingInputSchema>;
