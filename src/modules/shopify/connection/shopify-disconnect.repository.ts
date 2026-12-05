import { prisma } from '../../../lib/prisma.js';

export class ShopifyDisconnectRepository {
  findStore(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: {
        id: true,
        myshopifyDomain: true,
        shopifyConnection: {
          select: {
            id: true,
            status: true,
            accessTokenCiphertext: true,
            accessTokenExpiresAt: true,
            refreshTokenCiphertext: true,
            refreshTokenExpiresAt: true,
            scopes: true,
            apiVersion: true,
          },
        },
      },
    });
  }

  async markDisconnected(storeId: string, providerUninstalled: boolean) {
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.shopifyConnection.update({
        where: { storeId },
        data: {
          status: providerUninstalled ? 'UNINSTALLED' : 'DISCONNECTED',
          uninstalledAt: providerUninstalled ? now : null,
          nextReconciliationAt: null,
          reconciliationClaimedAt: null,
        },
      });

      await tx.pixelInstallation.updateMany({
        where: { storeId },
        data: {
          status: 'DISABLED',
          shopifyWebPixelId: null,
          pendingCollectorTokenHash: null,
          pendingCollectorTokenPrefix: null,
          lastError: null,
        },
      });
    });
  }
}

export const shopifyDisconnectRepository = new ShopifyDisconnectRepository();
