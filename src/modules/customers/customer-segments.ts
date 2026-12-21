/**
 * Who the store's customers are by how often they buy, and who to win back. Pure; aggregates only, no key leaves it.
 * Lifetime orders is Shopify's own count on the customer's latest order when it said, else the orders seen in the window.
 * Revenue is the sum of known order revenue; orders whose revenue is unknown are counted separately, never as 0.
 */
import type { CustomerOrderFact } from './customer-aggregates.js';

export const SEGMENT_CONFIG = { repeatFrom: 2, loyalFrom: 4, atRiskAfterDays: 60, lapsedAfterDays: 90 } as const;
export type SegmentKey = 'ONE_TIME' | 'REPEAT' | 'LOYAL';

const dayNumber = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

export function buildSegments(facts: CustomerOrderFact[], today: string) {
  type Customer = { orders: number; maxIndex: number; last: string; revenue: number; unknownRevenueOrders: number };
  const customers = new Map<string, Customer>();
  for (const fact of facts) {
    if (!fact.customerKey) continue;
    const entry = customers.get(fact.customerKey) ?? { orders: 0, maxIndex: 0, last: fact.date, revenue: 0, unknownRevenueOrders: 0 };
    entry.orders += 1;
    entry.maxIndex = Math.max(entry.maxIndex, fact.customerOrderIndex ?? 0);
    if (fact.date > entry.last) entry.last = fact.date;
    if (fact.netRevenue === null) entry.unknownRevenueOrders += 1;
    else entry.revenue += fact.netRevenue;
    customers.set(fact.customerKey, entry);
  }

  const empty = () => ({ customers: 0, orders: 0, revenue: 0, ordersWithUnknownRevenue: 0 });
  const segments: Record<SegmentKey, ReturnType<typeof empty>> = { ONE_TIME: empty(), REPEAT: empty(), LOYAL: empty() };
  let atRisk = 0;
  let lapsed = 0;
  const todayNumber = dayNumber(today);
  for (const customer of customers.values()) {
    const lifetime = Math.max(customer.orders, customer.maxIndex);
    const key: SegmentKey = lifetime >= SEGMENT_CONFIG.loyalFrom ? 'LOYAL' : lifetime >= SEGMENT_CONFIG.repeatFrom ? 'REPEAT' : 'ONE_TIME';
    const segment = segments[key];
    segment.customers += 1;
    segment.orders += customer.orders;
    segment.revenue += customer.revenue;
    segment.ordersWithUnknownRevenue += customer.unknownRevenueOrders;
    if (lifetime >= SEGMENT_CONFIG.repeatFrom) {
      const quiet = todayNumber - dayNumber(customer.last);
      if (quiet >= SEGMENT_CONFIG.lapsedAfterDays) lapsed += 1;
      else if (quiet >= SEGMENT_CONFIG.atRiskAfterDays) atRisk += 1;
    }
  }
  const total = customers.size;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    customers: total,
    segments: (Object.keys(segments) as SegmentKey[]).map((key) => ({
      key,
      customers: segments[key].customers,
      sharePct: total === 0 ? null : round((segments[key].customers / total) * 100),
      orders: segments[key].orders,
      revenue: round(segments[key].revenue),
      ordersWithUnknownRevenue: segments[key].ordersWithUnknownRevenue,
    })),
    winBack: {
      note: `Repeat customers who have not ordered for ${SEGMENT_CONFIG.atRiskAfterDays}+ days (at risk) or ${SEGMENT_CONFIG.lapsedAfterDays}+ days (lapsed). Counts only: no customer is listed.`,
      atRisk,
      lapsed,
    },
  };
}
