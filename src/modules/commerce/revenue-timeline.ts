import type { OrderFacts, RevenueState } from './order-facts.js';

/*
 * Revenue timelines (AHM-12, REV-02..REV-04). Two series over the same facts:
 *  - eventDate: when the revenue state took effect. For Shopify-only (Assumed/Pending)
 *    that is the order-created instant in the store timezone; courier delivery dates
 *    arrive in Phase 2 via `eventAt`.
 *  - cohortDate: the original Shopify order-created date, which never moves (REV-04).
 * Amounts that are missing stay Unknown (counted, not summed as zero).
 */

export interface TimelineOrder {
  facts: OrderFacts;
  amount: number | null;
  /** Instant the current revenue state took effect; defaults to facts.assumedAt. */
  eventAt?: Date | null;
  /**
   * When revenue was first recognised, for an order a courier outcome has since reversed (REV-05). The event
   * series then shows it as Delivered on that date and as Excluded on `eventAt`; the cohort series never moves.
   */
  recognisedAt?: Date | null;
}

export interface TimelineBucket {
  date: string;
  byState: Partial<
    Record<RevenueState, { orders: number; amount: number; unknownAmountOrders: number }>
  >;
  /** Assumed + Pending/Unverified + Delivered, excluding Excluded/Unknown (REV-03, no probability weighting). */
  expectedAmount: number;
  expectedUnknownAmountOrders: number;
}

const EXPECTED: RevenueState[] = ['ASSUMED', 'PENDING_UNVERIFIED', 'DELIVERED'];

function addTo(bucket: TimelineBucket, state: RevenueState, amount: number | null) {
  const cell = (bucket.byState[state] ??= { orders: 0, amount: 0, unknownAmountOrders: 0 });
  cell.orders += 1;
  if (amount === null) cell.unknownAmountOrders += 1;
  else cell.amount += amount;
  if (EXPECTED.includes(state)) {
    if (amount === null) bucket.expectedUnknownAmountOrders += 1;
    else bucket.expectedAmount += amount;
  }
}

function toBuckets(map: Map<string, TimelineBucket>): TimelineBucket[] {
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function bucketFor(map: Map<string, TimelineBucket>, date: string): TimelineBucket {
  let bucket = map.get(date);
  if (!bucket) {
    bucket = { date, byState: {}, expectedAmount: 0, expectedUnknownAmountOrders: 0 };
    map.set(date, bucket);
  }
  return bucket;
}

export function buildRevenueTimelines(
  orders: TimelineOrder[],
  eventDateOf: (instant: Date) => string,
): { eventSeries: TimelineBucket[]; cohortSeries: TimelineBucket[] } {
  const events = new Map<string, TimelineBucket>();
  const cohorts = new Map<string, TimelineBucket>();
  const seen = new Set<string>();
  for (const order of orders) {
    // Idempotent on replay: one canonical order contributes once.
    if (seen.has(order.facts.shopifyOrderId)) continue;
    seen.add(order.facts.shopifyOrderId);
    const state = order.facts.revenueState;
    addTo(bucketFor(cohorts, order.facts.cohortDate), state, order.amount);
    const eventAt = order.eventAt ?? order.facts.assumedAt;
    if (eventAt) addTo(bucketFor(events, eventDateOf(eventAt)), state, order.amount);
    if (order.recognisedAt && state === 'EXCLUDED')
      addTo(bucketFor(events, eventDateOf(order.recognisedAt)), 'DELIVERED', order.amount);
  }
  return { eventSeries: toBuckets(events), cohortSeries: toBuckets(cohorts) };
}
