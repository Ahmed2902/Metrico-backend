/** Store-scoped rollout flags (AHM-69). Only registered keys exist; anything else is off. */
export const ROLLOUT_KEYS = [
  'inventory-read',
  'frontend-read-path',
  /** Lets a connected AI client save, change and forget Store memory. Off until the owner turns it on. */
  'memory-ai-write',
] as const;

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
