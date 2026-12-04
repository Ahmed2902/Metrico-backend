import { prisma } from '../../lib/prisma.js';

export class SyncHealthRepository {
  storeConnections(storeId: string) {
    return prisma.store.findUnique({
      where: { id: storeId },
      select: {
        shopifyConnection: { select: { status: true, lastSyncedAt: true } },
        adConnections: { select: { provider: true, status: true, lastSyncedAt: true } },
      },
    });
  }
}
