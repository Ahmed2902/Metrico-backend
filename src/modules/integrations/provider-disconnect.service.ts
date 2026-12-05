import { invalidateStoreDecisionCaches } from '../../lib/store-decision-cache.js';
import type { AdProvider } from '../ad-connections/index.js';
import {
  providerDisconnectRepository,
  type ProviderDisconnectRepository,
} from './provider-disconnect.repository.js';

/**
 * Disconnect this store from one advertising channel. Never revoke a token that another store may
 * also use. Every channel shares one connection shape, so one statement clears credentials,
 * identity and selections for any provider.
 */
export async function disconnectAdvertisingProvider(
  storeId: string,
  provider: AdProvider,
  repository: ProviderDisconnectRepository = providerDisconnectRepository,
) {
  await repository.disconnect(storeId, provider);
  await invalidateStoreDecisionCaches(storeId);
  return { disconnected: true };
}
