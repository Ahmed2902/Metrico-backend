import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

export type AuditRow = {
  id: string;
  action: string;
  category: string;
  actorKind: string;
  actorUserId: string | null;
  actorLabel: string | null;
  targetType: string | null;
  targetId: string | null;
  summary: string;
  metadata: unknown;
  createdAt: Date;
};

export type NewAuditRow = {
  storeId: string;
  action: string;
  category: string;
  actorKind: 'USER' | 'SYSTEM';
  actorUserId: string | null;
  actorLabel: string | null;
  targetType: string | null;
  targetId: string | null;
  summary: string;
  metadata: Prisma.InputJsonValue | null;
  idempotencyKey: string | null;
};

const SELECT = { id: true, action: true, category: true, actorKind: true, actorUserId: true, actorLabel: true, targetType: true, targetId: true, summary: true, metadata: true, createdAt: true } as const;

export class AuditRepository {
  /** Appends one entry. A repeat of the same idempotency key on a store is ignored. Returns whether a row was written. */
  async append(row: NewAuditRow): Promise<boolean> {
    const { metadata, ...rest } = row;
    const result = await prisma.auditEntry.createMany({ data: [{ ...rest, ...(metadata ? { metadata } : {}) }], skipDuplicates: true });
    return result.count === 1;
  }

  /** The name a person goes by on this store: what Shopify says, else their account name. Never a synthetic sign-in address. */
  async actorLabel(storeId: string, userId: string): Promise<string | null> {
    const identity = await prisma.shopifyUserIdentity.findFirst({ where: { storeId, userId }, select: { displayName: true, email: true } });
    if (identity?.displayName) return identity.displayName;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
    if (user?.name) return user.name;
    const address = identity?.email ?? user?.email ?? null;
    return address && !address.endsWith('@identity.invalid') ? address : null;
  }

  async page(storeId: string, filter: { category?: string; action?: string; actorUserId?: string; from?: Date; to?: Date; before?: { createdAt: Date; id: string } }, limit: number): Promise<AuditRow[]> {
    const where: Prisma.AuditEntryWhereInput = {
      storeId,
      ...(filter.category ? { category: filter.category } : {}),
      ...(filter.action ? { action: filter.action } : {}),
      ...(filter.actorUserId ? { actorUserId: filter.actorUserId } : {}),
      ...(filter.from || filter.to ? { createdAt: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lt: filter.to } : {}) } } : {}),
      ...(filter.before ? { OR: [{ createdAt: { lt: filter.before.createdAt } }, { createdAt: filter.before.createdAt, id: { lt: filter.before.id } }] } : {}),
    };
    return prisma.auditEntry.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit, select: SELECT });
  }
}

export const auditRepository = new AuditRepository();
