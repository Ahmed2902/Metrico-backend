import type { StoreRole } from '../../generated/prisma/client.js';
import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { billingService } from '../billing/index.js';
import { openAppUrl, sendInviteEmail, type InviteSender } from './team.email.js';
import { can } from '../stores/index.js';
import { teamRepository, type TeamRepository, type Tx } from './team.repository.js';

export const INVITATION_TTL_DAYS = 7;
export const RESEND_COOLDOWN_MS = 60_000;
const DAY = 86_400_000;

/** Roles an invitation can carry. The Owner is whoever Shopify says owns the store; nobody is invited as Owner. */
export type InvitableRole = Exclude<StoreRole, 'OWNER'>;
export interface Actor {
  userId: string;
  role: StoreRole;
}
export interface SeatLimit {
  plan: string;
  limit: number;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** Only someone who may manage Admins hands out or takes away the Admin role; an Admin manages Analysts and Viewers. */
function assertMayManage(actor: Actor, targetRole: StoreRole, grantedRole?: StoreRole) {
  if (targetRole === 'OWNER') throw new AppError('The store owner cannot be changed here. Ownership follows the Shopify account owner.', 403, 'OWNER_PROTECTED');
  if (!can(actor.role, 'manageAdmins') && (targetRole === 'ADMIN' || grantedRole === 'ADMIN')) {
    throw new AppError('Only the store owner can manage Admins.', 403, 'OWNER_REQUIRED');
  }
}

export class TeamService {
  constructor(
    private readonly repository: TeamRepository = teamRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly sendInvite: InviteSender = sendInviteEmail,
    private readonly seatLimit: (storeId: string) => Promise<SeatLimit> = defaultSeatLimit,
  ) {}

  /** Members, pending invitations and the seats they take. */
  async overview(storeId: string) {
    const now = this.now();
    const [members, invitations, seat] = await Promise.all([this.repository.members(storeId), this.repository.invitations(storeId), this.seatLimit(storeId)]);
    const pending = invitations.map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      status: i.expiresAt.getTime() > now.getTime() ? ('PENDING' as const) : ('EXPIRED' as const),
      expiresAt: i.expiresAt,
      invitedAt: i.createdAt,
      lastSentAt: i.lastSentAt,
    }));
    const active = members.filter((m) => m.status === 'ACTIVE').length;
    const holding = pending.filter((i) => i.status === 'PENDING').length;
    return { members, invitations: pending, seats: seatSummary(seat, active, holding) };
  }

  async invite(actor: Actor, storeId: string, input: { email: string; role: InvitableRole }, context: { storeName: string; myshopifyDomain: string | null; inviterName: string | null }) {
    if ((input.role as StoreRole) === 'OWNER') throw new AppError('Nobody is invited as Owner.', 422, 'INVALID_ROLE');
    assertMayManage(actor, input.role, input.role);
    const email = normalizeEmail(input.email);
    const seat = await this.seatLimit(storeId);
    const now = this.now();
    const invitation = await this.repository.transaction(async (tx) => {
      await this.repository.lockStore(tx, storeId);
      const existing = await this.repository.memberWithEmail(tx, storeId, email);
      if (existing) {
        throw new AppError(
          existing.disabledAt ? 'This person was removed from the store. Restore them instead of inviting them again.' : 'This person is already on the team.',
          409,
          existing.disabledAt ? 'MEMBER_DISABLED' : 'ALREADY_MEMBER',
          { userId: existing.userId },
        );
      }
      if (await this.repository.pendingInvitationFor(tx, storeId, email, now)) {
        throw new AppError('This address already has a pending invitation. Resend it instead.', 409, 'INVITATION_EXISTS');
      }
      await this.assertSeatFree(tx, storeId, seat, now);
      return this.repository.createInvitation(tx, { storeId, email, role: input.role, invitedByUserId: actor.userId, expiresAt: new Date(now.getTime() + INVITATION_TTL_DAYS * DAY) });
    });
    const emailSent = await this.deliver(invitation, context);
    return { invitation: shapeInvitation(invitation, now), emailSent };
  }

  async resend(actor: Actor, storeId: string, invitationId: string, context: { storeName: string; myshopifyDomain: string | null; inviterName: string | null }) {
    const now = this.now();
    const invitation = await this.repository.transaction(async (tx) => {
      await this.repository.lockStore(tx, storeId);
      const current = await this.repository.invitation(storeId, invitationId, tx);
      if (!current || current.acceptedAt || current.revokedAt) throw new AppError('Invitation not found', 404, 'INVITATION_NOT_FOUND');
      assertMayManage(actor, current.role, current.role);
      if (now.getTime() - current.lastSentAt.getTime() < RESEND_COOLDOWN_MS) {
        throw new AppError('This invitation was sent a moment ago. Try again in a minute.', 429, 'INVITATION_RESEND_COOLDOWN');
      }
      // An expired invitation no longer holds a seat; sending it again takes one back.
      if (current.expiresAt.getTime() <= now.getTime()) await this.assertSeatFree(tx, storeId, await this.seatLimit(storeId), now);
      return this.repository.rotateInvitation(tx, current.id, { expiresAt: new Date(now.getTime() + INVITATION_TTL_DAYS * DAY), lastSentAt: now });
    });
    const emailSent = await this.deliver(invitation, context);
    return { invitation: shapeInvitation(invitation, now), emailSent };
  }

  async cancelInvitation(actor: Actor, storeId: string, invitationId: string) {
    await this.repository.transaction(async (tx) => {
      await this.repository.lockStore(tx, storeId);
      const current = await this.repository.invitation(storeId, invitationId, tx);
      if (!current || current.acceptedAt || current.revokedAt) throw new AppError('Invitation not found', 404, 'INVITATION_NOT_FOUND');
      assertMayManage(actor, current.role, current.role);
      await this.repository.revokeInvitation(tx, current.id, this.now());
    });
    return { revoked: true };
  }

  async changeRole(actor: Actor, storeId: string, userId: string, role: InvitableRole) {
    if (userId === actor.userId) throw new AppError('You cannot change your own role.', 403, 'SELF_CHANGE');
    return this.repository.transaction(async (tx) => {
      await this.repository.lockStore(tx, storeId);
      const target = await this.repository.member(storeId, userId, tx);
      if (!target) throw new AppError('Member not found', 404, 'MEMBER_NOT_FOUND');
      assertMayManage(actor, target.role, role);
      if (target.status === 'DISABLED') throw new AppError('Restore this person before changing their role.', 409, 'MEMBER_DISABLED');
      await this.repository.setRole(tx, storeId, userId, role);
      return { userId, role };
    });
  }

  /** Takes the person off the team at once: they cannot open the store, and their AI clients stop working. */
  async remove(actor: Actor, storeId: string, userId: string) {
    if (userId === actor.userId) throw new AppError('You cannot remove yourself.', 403, 'SELF_CHANGE');
    return this.repository.transaction(async (tx) => {
      await this.repository.lockStore(tx, storeId);
      const target = await this.repository.member(storeId, userId, tx);
      if (!target) throw new AppError('Member not found', 404, 'MEMBER_NOT_FOUND');
      assertMayManage(actor, target.role);
      if (target.accountOwner) throw new AppError('The Shopify account owner cannot be removed.', 403, 'OWNER_PROTECTED');
      const at = this.now();
      if (target.status === 'ACTIVE') await this.repository.disable(tx, storeId, userId, 'REMOVED', at);
      const revoked = await this.repository.revokeAccess(tx, storeId, userId, at);
      return { userId, removed: true, revoked };
    });
  }

  async restore(actor: Actor, storeId: string, userId: string, role?: InvitableRole) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockStore(tx, storeId);
      const target = await this.repository.member(storeId, userId, tx);
      if (!target || target.status !== 'DISABLED') throw new AppError('Member not found', 404, 'MEMBER_NOT_FOUND');
      const next = role ?? (target.role === 'OWNER' ? 'ANALYST' : (target.role as InvitableRole));
      assertMayManage(actor, target.role, next);
      await this.assertSeatFree(tx, storeId, await this.seatLimit(storeId), this.now());
      await this.repository.enable(tx, storeId, userId, next);
      return { userId, role: next };
    });
  }

  /**
   * After a downgrade the Owner picks who keeps a seat (AHM-85). People left out are disabled, not deleted, and lose access
   * at once; pending invitations are revoked, newest first, until what is left fits.
   */
  async applySeatSelection(actor: Actor, storeId: string, keepUserIds: string[]) {
    if (!can(actor.role, 'manageSeats')) throw new AppError('Only the store owner chooses who keeps a seat.', 403, 'OWNER_REQUIRED');
    const seat = await this.seatLimit(storeId);
    return this.repository.transaction(async (tx) => {
      await this.repository.lockStore(tx, storeId);
      const now = this.now();
      const members = await this.repository.members(storeId);
      const active = members.filter((m) => m.status === 'ACTIVE');
      const owners = active.filter((m) => m.role === 'OWNER' || m.accountOwner);
      const keep = new Set(keepUserIds);
      for (const id of keep) if (!active.some((m) => m.userId === id)) throw new AppError('Only active members can keep a seat.', 422, 'INVALID_SELECTION');
      const kept = new Set([...owners.map((m) => m.userId), ...keep]);
      if (kept.size > seat.limit) throw new AppError(`Your plan has ${seat.limit} seats. Choose at most ${seat.limit - owners.length} people besides the owner.`, 422, 'SEAT_SELECTION_TOO_LARGE', { limit: seat.limit });
      const disabled: string[] = [];
      for (const m of active) {
        if (kept.has(m.userId)) continue;
        await this.repository.disable(tx, storeId, m.userId, 'SEAT_LIMIT', now);
        await this.repository.revokeAccess(tx, storeId, m.userId, now);
        disabled.push(m.userId);
      }
      const pending = (await this.repository.invitations(storeId)).filter((i) => i.expiresAt.getTime() > now.getTime());
      let room = seat.limit - kept.size;
      const revokedInvitations: string[] = [];
      for (const invitation of [...pending].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
        if (room > 0) {
          room -= 1;
          continue;
        }
        await this.repository.revokeInvitation(tx, invitation.id, now);
        revokedInvitations.push(invitation.id);
      }
      return { disabled, revokedInvitations, kept: [...kept] };
    });
  }

  private async assertSeatFree(tx: Tx, storeId: string, seat: SeatLimit, now: Date) {
    const [members, invitations] = await Promise.all([this.repository.activeMemberCount(tx, storeId), this.repository.pendingInvitationCount(tx, storeId, now)]);
    if (members + invitations >= seat.limit) {
      throw new AppError(
        `All ${seat.limit} seats on the ${seat.plan} plan are taken (${members} on the team, ${invitations} invited). Remove someone, cancel an invitation, or upgrade your plan to add more.`,
        409,
        'SEAT_LIMIT_REACHED',
        { limit: seat.limit, members, invitations, plan: seat.plan },
      );
    }
  }

  private async deliver(invitation: { id: string; email: string; role: StoreRole; expiresAt: Date; lastSentAt: Date }, context: { storeName: string; myshopifyDomain: string | null; inviterName: string | null }) {
    try {
      await this.sendInvite({ to: invitation.email, storeName: context.storeName, inviterName: context.inviterName, role: invitation.role, expiresAt: invitation.expiresAt, openUrl: openAppUrl(context.myshopifyDomain), sendKey: `${invitation.id}/${invitation.lastSentAt.toISOString()}` });
      return true;
    } catch (error) {
      // The invitation exists and holds its seat; the person can be sent it again.
      logger.warn({ invitationId: invitation.id, error: error instanceof Error ? error.message : String(error) }, 'Invitation email was not sent');
      return false;
    }
  }
}

function shapeInvitation(i: { id: string; email: string; role: StoreRole; expiresAt: Date; createdAt: Date; lastSentAt: Date }, now: Date) {
  return { id: i.id, email: i.email, role: i.role, status: i.expiresAt.getTime() > now.getTime() ? ('PENDING' as const) : ('EXPIRED' as const), expiresAt: i.expiresAt, invitedAt: i.createdAt, lastSentAt: i.lastSentAt };
}

export function seatSummary(seat: SeatLimit, members: number, invited: number) {
  const used = members + invited;
  return { plan: seat.plan, limit: seat.limit, used, members, invited, available: Math.max(0, seat.limit - used), overLimit: used > seat.limit };
}

async function defaultSeatLimit(storeId: string): Promise<SeatLimit> {
  const billing = await billingService.readLocal(storeId);
  return { plan: billing.effectivePlan === 'PRO' ? 'Pro' : 'Essentials', limit: billing.entitlements.maxSeats };
}

export const teamService = new TeamService();
