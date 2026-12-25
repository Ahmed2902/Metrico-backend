/** Store-scoped rollout flags (AHM-69). Only registered keys exist; anything else is off. */
export const ROLLOUT_KEYS = [
  'inventory-read',
  'frontend-read-path',
  'business-alerts',
  'order-discount-net',
  'ad-spend-freshness',
  'expenses',
] as const;

/** Line value after all discounts (docs/ORDER_DISCOUNTS.md). Every reader of that value follows this one key. */
export const ORDER_DISCOUNT_NET = 'order-discount-net' satisfies (typeof ROLLOUT_KEYS)[number];

/**
 * Keys nobody can switch on through the API yet, with the reason. Switching off always works. The entry of
 * `order-discount-net` goes away when a real discounted and partly refunded order has proven the refund assumption,
 * the one of `ad-spend-freshness` when the analytics overview counts unread ad days as the money statement does.
 */
export const NOT_READY: Partial<Record<(typeof ROLLOUT_KEYS)[number], string>> = {
  [ORDER_DISCOUNT_NET]: 'How Shopify reports refunds on discounted orders is not proven yet, so this cannot be switched on.',
  'ad-spend-freshness': 'The analytics overview still counts ad days that were not read as days without spend, so this cannot be switched on yet.',
};

export type RolloutKey = (typeof ROLLOUT_KEYS)[number];

export function isRolloutKey(key: string): key is RolloutKey {
  return (ROLLOUT_KEYS as readonly string[]).includes(key);
}

export interface FlagRow {
  key: string;
  enabled: boolean;
}

/** Missing row, unknown key or unreadable state all mean disabled (current behavior). */
export function isRolloutEnabled(
  rows: readonly FlagRow[] | null | undefined,
  key: string,
): boolean {
  if (!isRolloutKey(key) || !rows) return false;
  return rows.find((row) => row.key === key)?.enabled === true;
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
