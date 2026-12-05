import { prisma } from '../../lib/prisma.js';
import type { AdProvider } from '../ad-connections/index.js';
import { clearSelection } from '../ad-connections/index.js';

export class ProviderDisconnectRepository {
  /** Clear credentials, identity, selections and conversion destinations for one channel. */
  async disconnect(storeId: string, provider: AdProvider) {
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
  }
}

export const providerDisconnectRepository = new ProviderDisconnectRepository();
