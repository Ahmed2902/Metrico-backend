import { z } from 'zod';

/**
 * Lead time, safety buffer and supplier (AHM-198). A variant override beats a product override, which beats the store
 * default. Each field resolves on its own, so a variant can set only its lead time and still follow the product's buffer.
 * The resolution is pure so the forecast (AHM-199) and the Brain context use the same rule.
 */
export type PlanningSource = 'VARIANT' | 'PRODUCT' | 'STORE';

export interface StoreDefaults {
  leadTimeDays: number;
  safetyBufferDays: number;
  supplierName: string | null;
  lowStockThreshold: number;
  /** False until the merchant has saved the planning settings once: the numbers are then Metrico's starting values, not theirs. */
  merchantConfirmed: boolean;
}

export type OverrideValues = {
  leadTimeDays: number | null;
  safetyBufferDays: number | null;
  supplierName: string | null;
};

export interface Resolved<T> {
  value: T;
  /** NONE: nothing sets it (only a supplier can be missing). */
  source: PlanningSource | 'NONE';
  merchantConfirmed: boolean;
}

export interface ResolvedPlanning {
  leadTimeDays: Resolved<number>;
  safetyBufferDays: Resolved<number>;
  supplierName: Resolved<string | null>;
  /** Lead time plus safety buffer: how many days of demand a reorder point must cover. */
  coverDays: number;
}

function pick<T>(variant: T | null | undefined, product: T | null | undefined, store: T | null, storeConfirmed: boolean): Resolved<T | null> {
  if (variant !== null && variant !== undefined) return { value: variant, source: 'VARIANT', merchantConfirmed: true };
  if (product !== null && product !== undefined) return { value: product, source: 'PRODUCT', merchantConfirmed: true };
  if (store !== null) return { value: store, source: 'STORE', merchantConfirmed: storeConfirmed };
  return { value: null, source: 'NONE', merchantConfirmed: false };
}

export function resolvePlanning(defaults: StoreDefaults, productOverride: OverrideValues | null, variantOverride: OverrideValues | null): ResolvedPlanning {
  const leadTimeDays = pick(variantOverride?.leadTimeDays, productOverride?.leadTimeDays, defaults.leadTimeDays, defaults.merchantConfirmed) as Resolved<number>;
  const safetyBufferDays = pick(variantOverride?.safetyBufferDays, productOverride?.safetyBufferDays, defaults.safetyBufferDays, defaults.merchantConfirmed) as Resolved<number>;
  const supplierName = pick(variantOverride?.supplierName, productOverride?.supplierName, defaults.supplierName, defaults.merchantConfirmed);
  return { leadTimeDays, safetyBufferDays, supplierName, coverDays: leadTimeDays.value + safetyBufferDays.value };
}

const days = z.number().int().min(0).max(365);
const supplier = z.string().trim().min(1).max(120);

/** Body of a change to one product or variant. A field left out is unchanged; null makes it follow the next level up. */
export const overrideInputSchema = z
  .object({
    productId: z.uuid().optional(),
    variantId: z.uuid().optional(),
    leadTimeDays: days.nullable().optional(),
    safetyBufferDays: days.nullable().optional(),
    supplierName: supplier.nullable().optional(),
  })
  .strict()
  .refine((v) => (v.productId === undefined) !== (v.variantId === undefined), { message: 'Give either productId or variantId, not both', path: ['productId'] })
  .refine((v) => v.leadTimeDays !== undefined || v.safetyBufferDays !== undefined || v.supplierName !== undefined, { message: 'Give at least one of leadTimeDays, safetyBufferDays, supplierName', path: ['leadTimeDays'] });
export type OverrideInput = z.infer<typeof overrideInputSchema>;

export const planningHistoryQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25), page: z.coerce.number().int().min(1).default(1) }).strict();
export type PlanningHistoryQuery = z.infer<typeof planningHistoryQuerySchema>;

export const planningViewQuerySchema = z.object({ variantId: z.uuid().optional() }).strict();

export function applyPatch(current: OverrideValues | null, patch: Pick<OverrideInput, 'leadTimeDays' | 'safetyBufferDays' | 'supplierName'>): OverrideValues {
  return {
    leadTimeDays: patch.leadTimeDays === undefined ? (current?.leadTimeDays ?? null) : patch.leadTimeDays,
    safetyBufferDays: patch.safetyBufferDays === undefined ? (current?.safetyBufferDays ?? null) : patch.safetyBufferDays,
    supplierName: patch.supplierName === undefined ? (current?.supplierName ?? null) : patch.supplierName,
  };
}

export const isEmptyOverride = (v: OverrideValues) => v.leadTimeDays === null && v.safetyBufferDays === null && v.supplierName === null;
export const sameOverride = (a: OverrideValues | null, b: OverrideValues | null) =>
  (a?.leadTimeDays ?? null) === (b?.leadTimeDays ?? null) && (a?.safetyBufferDays ?? null) === (b?.safetyBufferDays ?? null) && (a?.supplierName ?? null) === (b?.supplierName ?? null);
