/**
 * Orders cancelled before they shipped, by reason (AHM-308). Pure.
 *
 * Counts only orders that never had a fulfilment: an order cancelled after a fulfilment is not counted here. Reasons are
 * Shopify's own enum; an unknown value goes to Other and a missing one is its own bucket. No order id or customer data
 * is returned, only counts.
 */
export const CANCEL_REASONS = ['CUSTOMER', 'INVENTORY', 'DECLINED', 'FRAUD', 'STAFF', 'OTHER', 'NO_REASON'] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

export const CANCEL_REASON_LABEL: Record<CancelReason, string> = {
  CUSTOMER: 'Customer changed their mind',
  INVENTORY: 'Out of stock',
  DECLINED: 'Payment declined',
  FRAUD: 'Fraud',
  STAFF: 'Cancelled by staff',
  OTHER: 'Other',
  NO_REASON: 'No reason given',
};

/** Fulfilment statuses that mean nothing has shipped yet. A missing status is treated as not fulfilled only for cancelled orders. */
export const NEVER_FULFILLED = [null, 'UNFULFILLED'] as const;

export function normaliseCancelReason(raw: string | null | undefined): CancelReason {
  if (raw === null || raw === undefined || raw.trim() === '') return 'NO_REASON';
  const key = raw.trim().toUpperCase();
  return (CANCEL_REASONS as readonly string[]).includes(key) && key !== 'NO_REASON' ? (key as CancelReason) : 'OTHER';
}

export interface CancelPeriodInput {
  /** All non-test orders created in the period. */
  orders: number;
  /** Cancelled-before-shipping orders by raw Shopify reason (null = none given). */
  cancelled: Array<{ reason: string | null; count: number }>;
}

const round = (n: number, places = 4) => Math.round(n * 10 ** places) / 10 ** places;
const rate = (n: number, d: number) => (d > 0 ? round(n / d) : null);

function summarise(period: CancelPeriodInput) {
  const counts = new Map<CancelReason, number>(CANCEL_REASONS.map((r) => [r, 0]));
  for (const row of period.cancelled) counts.set(normaliseCancelReason(row.reason), (counts.get(normaliseCancelReason(row.reason)) ?? 0) + row.count);
  const total = [...counts.values()].reduce((s, n) => s + n, 0);
  return { orders: period.orders, cancelled: total, rate: rate(total, period.orders), counts };
}

export function cancelledBreakdown(current: CancelPeriodInput, previous: CancelPeriodInput | null) {
  const cur = summarise(current);
  const prev = previous ? summarise(previous) : null;
  const reasons = CANCEL_REASONS.map((reason) => ({
    reason,
    label: CANCEL_REASON_LABEL[reason],
    count: cur.counts.get(reason) ?? 0,
    sharePercent: cur.cancelled > 0 ? round(((cur.counts.get(reason) ?? 0) / cur.cancelled) * 100, 1) : null,
    previousCount: prev ? (prev.counts.get(reason) ?? 0) : null,
  })).filter((r) => r.count > 0 || (r.previousCount ?? 0) > 0);
  return {
    orders: cur.orders,
    cancelled: cur.cancelled,
    cancelRate: cur.rate,
    previous: prev ? { orders: prev.orders, cancelled: prev.cancelled, cancelRate: prev.rate } : null,
    change: prev && cur.rate !== null && prev.rate !== null ? { points: round((cur.rate - prev.rate) * 100, 1) } : null,
    reasons,
    basis: 'Orders created in the period that were cancelled before any fulfilment. Orders cancelled after shipping are not counted here.',
  };
}
