import { prisma } from '../../lib/prisma.js';

const linkSelect = { id: true, storeId: true, reportId: true, expiresAt: true, revokedAt: true, createdByUserId: true, viewCount: true, lastViewedAt: true, createdAt: true } as const;
const LOG_RETENTION_DAYS = 90;

export class ReportLinkRepository {
  reportExists(storeId: string, reportId: string) {
    return prisma.reportSnapshot.count({ where: { id: reportId, storeId } });
  }

  activeCount(storeId: string, reportId: string, now: Date) {
    return prisma.reportPublicLink.count({ where: { storeId, reportId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } });
  }

  create(data: { storeId: string; reportId: string; tokenHash: string; expiresAt: Date | null; createdByUserId: string | null; createdAt: Date }) {
    return prisma.reportPublicLink.create({ data, select: linkSelect });
  }

  list(storeId: string, reportId?: string) {
    return prisma.reportPublicLink.findMany({ where: { storeId, ...(reportId ? { reportId } : {}) }, orderBy: { createdAt: 'desc' }, take: 200, select: linkSelect });
  }

  find(storeId: string, linkId: string) {
    return prisma.reportPublicLink.findFirst({ where: { id: linkId, storeId }, select: linkSelect });
  }

  /** Idempotent: a link that is already revoked keeps its first revocation time. */
  async revoke(linkId: string, userId: string | null, now: Date) {
    await prisma.reportPublicLink.updateMany({ where: { id: linkId, revokedAt: null }, data: { revokedAt: now, revokedByUserId: userId } });
  }

  accesses(linkId: string, limit: number) {
    return prisma.reportLinkAccess.findMany({ where: { linkId }, orderBy: { occurredAt: 'desc' }, take: limit, select: { occurredAt: true, event: true, country: true } });
  }

  byTokenHash(tokenHash: string) {
    return prisma.reportPublicLink.findUnique({ where: { tokenHash }, select: linkSelect });
  }

  /** A link only serves while its store is still connected to Shopify: an uninstall stops every public link at once. */
  async shopifyConnected(storeId: string) {
    const connection = await prisma.shopifyConnection.findFirst({ where: { storeId }, select: { status: true } });
    return connection !== null && connection.status !== 'UNINSTALLED' && connection.status !== 'DISCONNECTED';
  }

  /** Logs the access and keeps the counters; log rows older than the retention window are removed with it. */
  async record(linkId: string, event: 'VIEWED' | 'EXPIRED' | 'REVOKED', country: string | null, now: Date) {
    const cutoff = new Date(now.getTime() - LOG_RETENTION_DAYS * 86_400_000);
    await prisma.$transaction([
      prisma.reportLinkAccess.create({ data: { linkId, event, country, occurredAt: now } }),
      prisma.reportLinkAccess.deleteMany({ where: { linkId, occurredAt: { lt: cutoff } } }),
      ...(event === 'VIEWED' ? [prisma.reportPublicLink.update({ where: { id: linkId }, data: { viewCount: { increment: 1 }, lastViewedAt: now } })] : []),
    ]);
  }
}
