import type { AdvertisingProvider } from '../../generated/prisma/client.js';

/**
 * Every advertising channel Metrico can connect. This is the Prisma `AdvertisingProvider` enum, so
 * a new channel is one enum value plus a provider module: no new connection table.
 */
export type AdProvider = AdvertisingProvider;

export const AD_PROVIDERS = ['META', 'TIKTOK', 'GOOGLE_ADS'] as const satisfies readonly AdProvider[];

/** Statuses in which a channel counts as connected (it may still need reauthorization). */
export const CONNECTED_STATUSES = ['ACTIVE', 'REAUTH_REQUIRED'] as const;

export function isConnectedStatus(status: string | null | undefined) {
  return status === 'ACTIVE' || status === 'REAUTH_REQUIRED';
}

/** Compound unique key for `findUnique` / `upsert` / `update` on `prisma.adConnection`. */
export function adConnectionKey(storeId: string, provider: AdProvider) {
  return { storeId_provider: { storeId, provider } };
}

/**
 * Select a store's channel connections alongside the store. Spread it into a Prisma `select` /
 * `include` and read the result with `connectionFor`.
 */
export function adConnectionsSelect<S extends Record<string, true>>(fields: S) {
  return { adConnections: { select: { provider: true, ...fields } } } as const;
}

/** Pick one channel's connection out of a store's `adConnections`. */
export function connectionFor<T extends { provider: AdProvider }>(
  store: { adConnections?: readonly T[] | null } | null | undefined,
  provider: AdProvider,
): T | null {
  return store?.adConnections?.find((connection) => connection.provider === provider) ?? null;
}

type ConnectionSummary = { provider: AdProvider; status: string; lastSyncedAt: Date | null };

/**
 * The store summary API still exposes one object per channel (`metaConnection`, `tiktokConnection`,
 * `googleAdsConnection`) next to the generic `adConnections` list, so a frontend deployed before or
 * after this change keeps working. New code should read `adConnections`.
 */
export function channelSummary(
  store: { adConnections: readonly ConnectionSummary[] },
  provider: AdProvider,
) {
  const found = connectionFor(store, provider);
  return found ? { status: found.status, lastSyncedAt: found.lastSyncedAt } : null;
}

export function withChannelSummaries<T extends { adConnections: readonly ConnectionSummary[] }>(store: T) {
  return {
    ...store,
    metaConnection: channelSummary(store, 'META'),
    tiktokConnection: channelSummary(store, 'TIKTOK'),
    googleAdsConnection: channelSummary(store, 'GOOGLE_ADS'),
  };
}
