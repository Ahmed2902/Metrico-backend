import type { Prisma, StoreRole } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

export type Tx = Prisma.TransactionClient;

/** Addresses the compatibility User table invents for Shopify staff. They are not real and are never shown. */
export const SYNTHETIC_EMAIL_SUFFIX = '@identity.invalid';

const memberSelect = {
  userId: true,
  role: true,
  disabledAt: true,
  disabledReason: true,
  createdAt: true,
  user: { select: { name: true, email: true, shopifyIdentities: { select: { storeId: true, email: true, displayName: true, accountOwner: true, lastSeenAt: true } } } },
} satisfies Prisma.StoreMembershipSelect;

export type MemberRow = Prisma.StoreMembershipGetPayload<{ select: typeof memberSelect }>;

export function memberView(row: MemberRow, storeId: string) {
  const identity = row.user.shopifyIdentities.find((i) => i.storeId === storeId) ?? null;
  const realEmail = row.user.email.endsWith(SYNTHETIC_EMAIL_SUFFIX) ? null : row.user.email;
  return {
    userId: row.userId,
    name: identity?.displayName ?? row.user.name ?? null,
    email: identity?.email ?? realEmail,
    role: row.role as StoreRole,
    status: row.disabledAt ? ('DISABLED' as const) : ('ACTIVE' as const),
    disabledReason: row.disabledReason,
    accountOwner: identity?.accountOwner ?? row.role === 'OWNER',
    lastSeenAt: identity?.lastSeenAt ?? null,
    joinedAt: row.createdAt,
  };
}

export class TeamRepository {
  transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return prisma.$transaction(work);
  }

  async members(storeId: string) {
    const rows = await prisma.storeMembership.findMany({ where: { storeId }, select: memberSelect, orderBy: { createdAt: 'asc' } });
    return rows.map((row) => memberView(row, storeId));
  }

  async member(storeId: string, userId: string, tx: Tx | typeof prisma = prisma) {
    const row = await tx.storeMembership.findUnique({ where: { userId_storeId: { userId, storeId } }, select: memberSelect });
    return row ? memberView(row, storeId) : null;
  }

  /** What the invitation email says about the store and who is inviting. */
  async mailContext(storeId: string, userId: string) {
    const [store, inviter] = await Promise.all([
      prisma.store.findUnique({ where: { id: storeId }, select: { name: true, myshopifyDomain: true } }),
      this.member(storeId, userId),
    ]);
    return { storeName: store?.name ?? 'your store', myshopifyDomain: store?.myshopifyDomain ?? null, inviterName: inviter?.name ?? null };
  }

  invitations(storeId: string) {
    return prisma.storeInvitation.findMany({
      where: { storeId, acceptedAt: null, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }

  invitation(storeId: string, id: string, tx: Tx | typeof prisma = prisma) {
    return tx.storeInvitation.findFirst({ where: { id, storeId } });
  }

  /** Serialises everything that changes the number of seats on one store, so two requests cannot both take the last one. */
  async lockStore(tx: Tx, storeId: string) {
    await tx.$queryRaw`SELECT id FROM "Store" WHERE id = ${storeId}::uuid FOR UPDATE`;
  }

  activeMemberCount(tx: Tx, storeId: string) {
    return tx.storeMembership.count({ where: { storeId, disabledAt: null } });
  }

  pendingInvitationCount(tx: Tx, storeId: string, now: Date) {
    return tx.storeInvitation.count({ where: { storeId, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } } });
  }

  pendingInvitationFor(tx: Tx, storeId: string, email: string, now: Date) {
    return tx.storeInvitation.findFirst({ where: { storeId, email, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } } });
  }

  /** Any member of the store, active or not, whose Shopify or sign-in address is this one. */
  async memberWithEmail(tx: Tx, storeId: string, email: string) {
    return tx.storeMembership.findFirst({
      where: {
        storeId,
        OR: [
          { user: { email: { equals: email, mode: 'insensitive' } } },
          { user: { shopifyIdentities: { some: { storeId, email: { equals: email, mode: 'insensitive' } } } } },
        ],
      },
      select: { userId: true, disabledAt: true, role: true },
    });
  }

  createInvitation(tx: Tx, data: { storeId: string; email: string; role: StoreRole; invitedByUserId: string | null; expiresAt: Date }) {
    return tx.storeInvitation.create({ data });
  }

  rotateInvitation(tx: Tx, id: string, data: { expiresAt: Date; lastSentAt: Date }) {
    return tx.storeInvitation.update({ where: { id }, data });
  }

  revokeInvitation(tx: Tx, id: string, at: Date) {
    return tx.storeInvitation.update({ where: { id }, data: { revokedAt: at } });
  }

  setRole(tx: Tx, storeId: string, userId: string, role: StoreRole) {
    return tx.storeMembership.update({ where: { userId_storeId: { userId, storeId } }, data: { role } });
  }

  disable(tx: Tx, storeId: string, userId: string, reason: 'REMOVED' | 'SEAT_LIMIT', at: Date) {
    return tx.storeMembership.update({ where: { userId_storeId: { userId, storeId } }, data: { disabledAt: at, disabledReason: reason } });
  }

  enable(tx: Tx, storeId: string, userId: string, role: StoreRole) {
    return tx.storeMembership.update({ where: { userId_storeId: { userId, storeId } }, data: { disabledAt: null, disabledReason: null, role } });
  }

  /**
   * Cuts off everything the person holds on this store: their AI-client tokens and any authorization code not yet
   * exchanged. Sign-in itself is refused by the membership check on the next request. Legacy refresh sessions belong to the
   * user, not the store, so they are revoked only when the person has no other active store.
   */
  async revokeAccess(tx: Tx, storeId: string, userId: string, at: Date) {
    const tokens = await tx.mcpRefreshToken.updateMany({ where: { storeId, userId, revokedAt: null }, data: { revokedAt: at } });
    await tx.mcpAuthorizationCode.updateMany({ where: { storeId, userId, usedAt: null }, data: { usedAt: at } });
    const others = await tx.storeMembership.count({ where: { userId, storeId: { not: storeId }, disabledAt: null } });
    let sessions = 0;
    if (others === 0) sessions = (await tx.refreshSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: at } })).count;
    return { aiTokens: tokens.count, sessions };
  }

  /** The invitation for this address, if one is waiting; the person's first sign-in turns it into a membership. */
  async claimInvitation(tx: Tx, input: { storeId: string; userId: string; email: string | null; emailVerified: boolean; now: Date }) {
    if (!input.email || !input.emailVerified) return null;
    const invitation = await this.pendingInvitationFor(tx, input.storeId, input.email.trim().toLowerCase(), input.now);
    if (!invitation) return null;
    const membership = await tx.storeMembership.findUnique({ where: { userId_storeId: { userId: input.userId, storeId: input.storeId } }, select: { role: true } });
    if (membership?.role === 'OWNER') return null;
    await tx.storeMembership.upsert({
      where: { userId_storeId: { userId: input.userId, storeId: input.storeId } },
      create: { userId: input.userId, storeId: input.storeId, role: invitation.role },
      update: { role: invitation.role, disabledAt: null, disabledReason: null },
    });
    await tx.storeInvitation.update({ where: { id: invitation.id }, data: { acceptedAt: input.now, acceptedByUserId: input.userId } });
    return invitation;
  }
}

export const teamRepository = new TeamRepository();
