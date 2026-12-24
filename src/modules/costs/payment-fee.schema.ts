import { z } from 'zod';

const isoDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const currency = z.string().regex(/^[A-Za-z]{3}$/, 'Use a three-letter currency code').transform((v) => v.toUpperCase());

export const feeRuleInputSchema = z.object({
  gatewayName: z.string().trim().min(1).max(80),
  percent: z.number().finite().min(0).max(100),
  fixedAmount: z.number().finite().min(0).max(1_000_000).default(0),
  currencyCode: currency.optional(),
  effectiveFrom: isoDate.optional(),
});
export type FeeRuleInput = z.infer<typeof feeRuleInputSchema>;

export const gatewayKeyParamsSchema = z.object({ gatewayKey: z.string().regex(/^[\p{L}\p{N}_]{1,80}$/u) });
export const feeRuleEndSchema = z.object({ effectiveUntil: isoDate.optional() });

/** What a Shopify sync hands the module: gateways for an order, and actual fee records. No HTTP route takes these. */
export const orderGatewaysSchema = z.array(z.object({ gatewayName: z.string().trim().min(1).max(120), amount: z.number().finite().nullable().optional() })).max(10);
export const actualFeeRecordSchema = z.object({
  orderId: z.uuid(),
  sourceId: z.string().min(1).max(200),
  feeAmount: z.number().finite(),
  currencyCode: currency,
  occurredAt: z.date(),
});
export type ActualFeeRecord = z.infer<typeof actualFeeRecordSchema>;
