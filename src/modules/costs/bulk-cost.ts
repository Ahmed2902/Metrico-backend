/**
 * Bulk "cost as % of price" planning (AHM-313). Pure: no database, no clock.
 *
 * A cost set this way is an estimate, so it never overwrites a cost the merchant or Shopify already gave unless the
 * merchant ticks "also replace existing costs". A variant with no price cannot be priced and is skipped, never set to 0.
 */
export const BULK_NOTE_PREFIX = 'bulk:';

export interface BulkVariant {
  variantId: string;
  productId: string;
  price: number | null;
  /** Whether the variant has a known unit cost today. */
  hasCost: boolean;
  /** The variant-level override this change would close, if any. */
  currentOverrideId: string | null;
}

export type BulkSkipReason = 'NO_PRICE' | 'HAS_COST';

export interface BulkPlan {
  apply: Array<{ variantId: string; productId: string; amount: number; closesOverrideId: string | null }>;
  skipped: Array<{ variantId: string; reason: BulkSkipReason }>;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function planBulkPercent(variants: BulkVariant[], percent: number, replaceExisting: boolean): BulkPlan {
  const plan: BulkPlan = { apply: [], skipped: [] };
  for (const v of variants) {
    if (v.price === null || !(v.price > 0)) {
      plan.skipped.push({ variantId: v.variantId, reason: 'NO_PRICE' });
      continue;
    }
    if (v.hasCost && !replaceExisting) {
      plan.skipped.push({ variantId: v.variantId, reason: 'HAS_COST' });
      continue;
    }
    plan.apply.push({ variantId: v.variantId, productId: v.productId, amount: round2((v.price * percent) / 100), closesOverrideId: v.currentOverrideId });
  }
  return plan;
}

/** The note saved on every override a batch creates, so the batch can be found and undone. */
export function bulkNote(batchId: string, percent: number, closedOverrideId: string | null): string {
  return `${BULK_NOTE_PREFIX}${batchId};pct=${percent};closed=${closedOverrideId ?? 'none'}`;
}

export function parseBulkNote(note: string | null): { batchId: string; percent: number; closedOverrideId: string | null } | null {
  if (!note?.startsWith(BULK_NOTE_PREFIX)) return null;
  const [batch, pct, closed] = note.slice(BULK_NOTE_PREFIX.length).split(';');
  const percent = Number(pct?.replace('pct=', ''));
  const closedId = closed?.replace('closed=', '');
  if (!batch || !Number.isFinite(percent)) return null;
  return { batchId: batch, percent, closedOverrideId: !closedId || closedId === 'none' ? null : closedId };
}
