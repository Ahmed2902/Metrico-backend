/** Store-scoped rollout flags (AHM-69). Only registered keys exist; anything else is off. */
export const ROLLOUT_KEYS = [
  'inventory-read',
  'frontend-read-path',
  'business-alerts',
  'order-discount-net',
  'ad-spend-freshness',
  'expenses',
  'cash-forecast',
  'sales-without-tax',
  'profit-and-loss',
] as const;

/** Line value after all discounts (docs/ORDER_DISCOUNTS.md). Every reader of that value follows this one key. */
export const ORDER_DISCOUNT_NET = 'order-discount-net' satisfies (typeof ROLLOUT_KEYS)[number];

/** Sales and profit without the tax inside prices (docs/SALES_WITHOUT_TAX.md). It only counts together with `order-discount-net`. */
export const SALES_WITHOUT_TAX = 'sales-without-tax' satisfies (typeof ROLLOUT_KEYS)[number];

/**
 * Keys nobody can switch on through the API yet, with the reason. Switching off always works. The entry of
 * `order-discount-net` goes away when a real discounted and partly refunded order has proven the refund assumption, the one of
 * `sales-without-tax` when such an order with tax in its prices has.
 */
export const NOT_READY: Partial<Record<(typeof ROLLOUT_KEYS)[number], string>> = {
  [ORDER_DISCOUNT_NET]: 'How Shopify reports refunds on discounted orders is not proven yet, so this cannot be switched on.',
  [SALES_WITHOUT_TAX]: 'How Shopify reports refunds when prices include tax is not proven yet, so this cannot be switched on.',
};

export type RolloutKey = (typeof ROLLOUT_KEYS)[number];

/** Keys that are on for every store (decided 2026-12-25). A store's own row still wins, so one store can be switched off. */
const ON_BY_DEFAULT: ReadonlySet<RolloutKey> = new Set(['ad-spend-freshness', 'profit-and-loss']);

export function isRolloutKey(key: string): key is RolloutKey {
  return (ROLLOUT_KEYS as readonly string[]).includes(key);
}

export interface FlagRow {
  key: string;
  enabled: boolean;
}

/** A missing row or an unreadable state means the default of the key: off, but for `ON_BY_DEFAULT`. An unknown key is always off. */
export function isRolloutEnabled(
  rows: readonly FlagRow[] | null | undefined,
  key: string,
): boolean {
  if (!isRolloutKey(key)) return false;
  return rows?.find((row) => row.key === key)?.enabled ?? ON_BY_DEFAULT.has(key);
}

/** Validates a change request and builds the audit entry. Throws for unregistered keys. */
export function buildFlagChange(
  storeId: string,
  key: string,
  previous: boolean | null,
  next: boolean,
  actorUserId: string | null,
  now: Date = new Date(),
) {
  if (!isRolloutKey(key)) throw new Error(`Unknown rollout key: ${key}`);
  return { storeId, key, previous, next, actorUserId, createdAt: now };
}
