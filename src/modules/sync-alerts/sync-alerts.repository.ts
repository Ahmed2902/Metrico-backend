import { prisma } from '../../lib/prisma.js';

export const ALERT_CONDITIONS = ['STALE', 'BUDGET_PAUSED', 'REAUTH_REQUIRED', 'IMPORT_FAILED'] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];
/** The condition is a sync condition for connections, or a business condition (provider STORE) written by the business alerts. */
export type NoticeKey = { provider: string; condition: string };

const LIVE = ['ACTIVE', 'REAUTH_REQUIRED'] as const;

export class SyncAlertsRepository {
  /** The next stores (by id) that still have a connection worth watching. A disconnected or uninstalled one is never alerted. */
  storeBatch(afterId: string | null, take: number) {
    return prisma.store.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        OR: [
          { shopifyConnection: { is: { status: { in: [...LIVE] } } } },
          { adConnections: { some: { status: { in: [...LIVE] } } } },
          { courierConnections: { some: { status: { in: [...LIVE] } } } },
        ],
      },
      orderBy: { id: 'asc' },
      take,
      select: {
        id: true,
        name: true,
        myshopifyDomain: true,
        shopifyConnection: { select: { id: true, status: true, lastSyncedAt: true } },
        adConnections: { select: { id: true, provider: true, status: true, lastSyncedAt: true } },
        courierConnections: { select: { provider: true, status: true } },
      },
    });
  }

  /** Whether the last import that finished for this connection failed. A run still going does not hide an earlier failure. */
  async lastImportFailed(connection: { shopifyConnectionId: string } | { adConnectionId: string }): Promise<boolean> {
    const last = await prisma.syncRun.findFirst({
      where: { ...connection, status: { in: ['SUCCEEDED', 'FAILED', 'PARTIAL'] } },
      orderBy: { createdAt: 'desc' },
      select: { status: true },
    });
    return last?.status === 'FAILED';
  }

  /** Records today's notices and returns the ones that are new. A condition already noticed today is not returned. */
  async claim(storeId: string, day: string, keys: NoticeKey[]): Promise<NoticeKey[]> {
    const fresh: NoticeKey[] = [];
    for (const key of keys) {
      const result = await prisma.syncAlertNotice.createMany({ data: [{ storeId, day, provider: key.provider, condition: key.condition }], skipDuplicates: true });
      if (result.count === 1) fresh.push(key);
    }
    return fresh;
  }

  /** Takes today's notices back when nothing could be sent, so the next run tries again. */
  async release(storeId: string, day: string, keys: NoticeKey[]): Promise<void> {
    if (keys.length === 0) return;
    await prisma.syncAlertNotice.deleteMany({ where: { storeId, day, OR: keys.map((key) => ({ provider: key.provider, condition: key.condition })) } });
  }

  /** Owners and Admins who are still on the store and have an address we can write to. */
  async recipients(storeId: string): Promise<Array<{ userId: string; name: string | null; email: string }>> {
    const rows = await prisma.storeMembership.findMany({
      where: { storeId, role: { in: ['OWNER', 'ADMIN'] }, disabledAt: null },
      select: { userId: true, user: { select: { name: true, email: true, shopifyIdentities: { where: { storeId }, select: { displayName: true, email: true } } } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.flatMap((row) => {
      const identity = row.user.shopifyIdentities[0];
      const email = identity?.email ?? (row.user.email.endsWith('@identity.invalid') ? null : row.user.email);
      return email ? [{ userId: row.userId, name: identity?.displayName ?? row.user.name ?? null, email: email.toLowerCase() }] : [];
    });
  }
}

export const syncAlertsRepository = new SyncAlertsRepository();
