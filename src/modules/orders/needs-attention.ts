/**
 * Home's "Needs attention" list for operational problems (AHM-314). Pure.
 *
 * Each check is a count, up to a few order numbers (never a buyer's name, email, phone or address) and a link into Shopify admin
 * that opens the matching list. Metrico only reads: it never fulfils or cancels an order. A check that cannot be answered is
 * reported as unavailable with a reason, never as "0 problems".
 */
export const DEFAULT_UNFULFILLED_HOURS = 24;
export const ORDER_NUMBER_LIMIT = 10;

export interface UnfulfilledOrder {
  name: string;
  /** Hours since the order was placed. */
  hoursOpen: number;
}

export function unfulfilledCheck(input: { orders: UnfulfilledOrder[]; total: number; hours: number; shopDomain: string }) {
  const oldest = input.orders.reduce((m, o) => Math.max(m, o.hoursOpen), 0);
  return {
    key: 'UNFULFILLED_ORDERS' as const,
    state: 'OK' as const,
    count: input.total,
    hours: input.hours,
    oldestHoursOpen: input.total > 0 ? Math.round(oldest) : null,
    orderNumbers: input.orders.slice(0, ORDER_NUMBER_LIMIT).map((o) => o.name),
    title: `${input.total} order${input.total === 1 ? '' : 's'} not fulfilled after ${input.hours} hours`,
    adminUrl: `https://${input.shopDomain}/admin/orders?query=${encodeURIComponent('fulfillment_status:unfulfilled status:open')}`,
  };
}

export function needsAttention(checks: Array<ReturnType<typeof unfulfilledCheck> | { key: string; state: 'NOT_AVAILABLE'; reason: string }>) {
  const open = checks.filter((c) => c.state === 'OK' && 'count' in c && c.count > 0);
  return { items: open, count: open.length, checks, empty: open.length === 0 };
}
