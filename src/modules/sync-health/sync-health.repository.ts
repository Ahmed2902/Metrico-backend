import { prisma } from '../../lib/prisma.js';

export class SyncHealthRepository {
  storeConnections(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: {
        shopifyConnection: { select: { status: true, lastSyncedAt: true } },
        metaConnection: { select: { status: true, lastSyncedAt: true } },
        tiktokConnection: { select: { status: true, lastSyncedAt: true } },
        googleAdsConnection: { select: { status: true, lastSyncedAt: true } },
      },
    });
  }
}
