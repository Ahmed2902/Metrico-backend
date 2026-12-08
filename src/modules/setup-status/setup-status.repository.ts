import { prisma } from '../../lib/prisma.js';

export class SetupStatusRepository {
  /** The store's Shopify connection and the newest sync that finished, which is what "first sync complete" means. */
  async shopify(storeId: string) {
    const connection = await prisma.shopifyConnection.findUnique({ where: { storeId }, select: { id: true, status: true, lastSyncedAt: true } });
    if (!connection) return null;
    const run = await prisma.syncRun.findFirst({
      where: { shopifyConnectionId: connection.id, status: { in: ['SUCCEEDED', 'PARTIAL'] } },
      orderBy: { finishedAt: 'desc' },
      select: { finishedAt: true },
    });
    return { status: connection.status, lastSyncedAt: connection.lastSyncedAt, lastFinishedRunAt: run?.finishedAt ?? null };
  }

  /** The Business Brain sections someone has written (version 1 or more). */
  async brainSectionsWritten(storeId: string) {
    const rows = await prisma.businessBrainSection.findMany({ where: { storeId, version: { gt: 0 } }, select: { section: true } });
    return new Set<string>(rows.map((r) => r.section));
  }

  activeAdPlatforms(storeId: string) {
    return prisma.adConnection.findMany({ where: { storeId, status: 'ACTIVE' }, select: { provider: true } });
  }

  activeCouriers(storeId: string) {
    return prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } });
  }

  /** AI clients that can still read this store: a token that is neither revoked nor expired. */
  async aiClients(storeId: string, now: Date) {
    const rows = await prisma.mcpRefreshToken.findMany({
      where: { storeId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { clientId: true, userId: true },
    });
    return new Set(rows.map((r) => `${r.userId}:${r.clientId}`)).size;
  }

  async skipped(storeId: string) {
    const rows = await prisma.setupStepSkip.findMany({ where: { storeId }, select: { step: true } });
    return new Set(rows.map((r) => r.step));
  }

  skip(storeId: string, step: string, userId: string | null) {
    return prisma.setupStepSkip.upsert({ where: { storeId_step: { storeId, step } }, create: { storeId, step, skippedByUserId: userId }, update: {} });
  }

  unskip(storeId: string, step: string) {
    return prisma.setupStepSkip.deleteMany({ where: { storeId, step } });
  }
}

export const setupStatusRepository = new SetupStatusRepository();
