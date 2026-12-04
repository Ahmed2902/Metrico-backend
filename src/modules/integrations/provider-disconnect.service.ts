import { prisma } from '../../lib/prisma.js';
import { invalidateStoreDecisionCaches } from '../../lib/store-decision-cache.js';
import type { AdProvider } from '../ad-connections/ad-connection.js';
import { clearSelection } from '../ad-connections/ad-selection.js';

/**
 * Disconnect this store from one advertising channel. Never revoke a token that another store may
 * also use. Every channel shares one connection shape, so one statement clears credentials,
 * identity and selections for any provider.
 */
export async function disconnectAdvertisingProvider(storeId: string, provider: AdProvider) {
  await prisma.$transaction(async (tx) => {
    const connection = await tx.adConnection.findUnique({
      where: { storeId_provider: { storeId, provider } },
      select: { id: true },
    });
    if (connection) await clearSelection(tx, provider, connection.id);
    await tx.adConnection.updateMany({
      where: { provider, storeId },
      data: {
        status: 'DISCONNECTED',
        accessTokenCiphertext: '',
        accessTokenExpiresAt: null,
        refreshTokenCiphertext: null,
        refreshTokenExpiresAt: null,
        externalUserId: null,
        externalBusinessId: null,
        scopes: [],
      },
    });
    // Also erase manually supplied Events API tokens and stop queued dispatches. Historical
    // reports and delivery records remain; reconnecting requires deliberate pixel setup again.
    await tx.conversionDestination.updateMany({
      where: { storeId, provider },
      data: { status: 'DISABLED', accessTokenCiphertext: null },
    });
  });
  await invalidateStoreDecisionCaches(storeId);
  return { disconnected: true };
}
