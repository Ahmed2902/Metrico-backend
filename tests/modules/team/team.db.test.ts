import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ShopifyEmbeddedAuthRepository } from '../../../src/modules/shopify/embedded/shopify-embedded-auth.repository.js';
import { TeamRepository } from '../../../src/modules/team/team.repository.js';
import { TeamService, type Actor } from '../../../src/modules/team/team.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];
const auth = new ShopifyEmbeddedAuthRepository();
// Sign-in reads the real clock, so the fake one must start from it or a fixed date eventually expires the invitation.
const NOW = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
const context = { storeName: 'Cairo Shop', myshopifyDomain: 'cairo.myshopify.com', inviterName: 'Owner' };

afterEach(async () => {
  for (const storeId of storeIds.splice(0)) await prisma.store.delete({ where: { id: storeId } });
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

function build(limit = 3, clock: { now: Date } = { now: NOW }) {
  const sent: Array<{ to: string; role: string }> = [];
  const service = new TeamService(
    new TeamRepository(),
    () => clock.now,
    async (mail) => {
      sent.push({ to: mail.to, role: mail.role });
    },
    async () => ({ plan: 'Essentials', limit }),
  );
  return { service, sent, clock };
}

async function newStore() {
  const unique = randomUUID();
  const shop = `team-${unique}.myshopify.com`;
  const profile = { id: `gid://shopify/Shop/${unique}`, name: 'Team', myshopifyDomain: shop, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', primaryDomain: null, enabledPresentmentCurrencies: ['EGP'], createdAt: NOW.toISOString() };
  const staff = (shopifyUserId: string, extra: Record<string, unknown> = {}, accountOwner = false) =>
    auth.provision({ shop, shopifyUserId, apiVersion: '2026-07', profile, associatedUser: { id: shopifyUserId, account_owner: accountOwner, collaborator: false, email_verified: true, ...extra } });
  const owner = await staff('1', { email: 'owner@example.com', first_name: 'Olive', last_name: 'Owner' }, true);
  storeIds.push(owner.storeId);
  userIds.push(owner.userId);
  return { storeId: owner.storeId, shop, owner, staff, ownerActor: { userId: owner.userId, role: 'OWNER' } as Actor };
}

describeDatabase('team members and seats with a real database (AHM-226)', () => {
  it('lists the owner with the name and address Shopify gave, never the synthetic one', async () => {
    const { storeId } = await newStore();
    const { service } = build();
    const overview = await service.overview(storeId);
    expect(overview.members).toHaveLength(1);
    expect(overview.members[0]).toMatchObject({ name: 'Olive Owner', email: 'owner@example.com', role: 'OWNER', status: 'ACTIVE' });
    expect(overview.seats).toMatchObject({ limit: 3, used: 1, members: 1, invited: 0, available: 2, overLimit: false });
  });

  it('counts pending invitations as seats and blocks the one that does not fit, with a clear message', async () => {
    const { storeId, ownerActor } = await newStore();
    const { service, sent } = build(3);
    await service.invite(ownerActor, storeId, { email: 'a@example.com', role: 'ANALYST' }, context);
    await service.invite(ownerActor, storeId, { email: 'b@example.com', role: 'VIEWER' }, context);
    expect(sent.map((m) => m.to)).toEqual(['a@example.com', 'b@example.com']);
    await expect(service.invite(ownerActor, storeId, { email: 'c@example.com', role: 'VIEWER' }, context)).rejects.toMatchObject({
      statusCode: 409,
      code: 'SEAT_LIMIT_REACHED',
      details: { limit: 3, members: 1, invitations: 2 },
    });
    expect((await service.overview(storeId)).seats).toMatchObject({ used: 3, available: 0 });
  });

  it('releases the seat when an invitation is cancelled or expires', async () => {
    const { storeId, ownerActor } = await newStore();
    const { service, clock } = build(2);
    const { invitation } = await service.invite(ownerActor, storeId, { email: 'a@example.com', role: 'ANALYST' }, context);
    await expect(service.invite(ownerActor, storeId, { email: 'b@example.com', role: 'ANALYST' }, context)).rejects.toMatchObject({ code: 'SEAT_LIMIT_REACHED' });
    await service.cancelInvitation(ownerActor, storeId, invitation.id);
    await service.invite(ownerActor, storeId, { email: 'b@example.com', role: 'ANALYST' }, context);
    clock.now = new Date(NOW.getTime() + 8 * 86_400_000);
    const overview = await service.overview(storeId);
    expect(overview.invitations[0]).toMatchObject({ status: 'EXPIRED' });
    expect(overview.seats).toMatchObject({ used: 1, invited: 0 });
    await service.invite(ownerActor, storeId, { email: 'c@example.com', role: 'VIEWER' }, context);
  });

  it('refuses a second invitation for the same address and an address already on the team', async () => {
    const { storeId, ownerActor } = await newStore();
    const { service } = build();
    await service.invite(ownerActor, storeId, { email: 'A@Example.com', role: 'ANALYST' }, context);
    await expect(service.invite(ownerActor, storeId, { email: 'a@example.com', role: 'VIEWER' }, context)).rejects.toMatchObject({ code: 'INVITATION_EXISTS' });
    await expect(service.invite(ownerActor, storeId, { email: 'OWNER@example.com', role: 'VIEWER' }, context)).rejects.toMatchObject({ code: 'ALREADY_MEMBER' });
  });

  it('turns the invitation into a membership on the invited person’s first sign-in, without taking a second seat', async () => {
    const { storeId, ownerActor, staff } = await newStore();
    const { service } = build(3);
    await service.invite(ownerActor, storeId, { email: 'Sara@Example.com', role: 'ADMIN' }, context);
    const joined = await staff('2', { email: 'sara@example.com', first_name: 'Sara', last_name: 'Ali' });
    userIds.push(joined.userId);
    expect(joined).toMatchObject({ role: 'ADMIN', disabled: false });
    const overview = await service.overview(storeId);
    expect(overview.invitations).toHaveLength(0);
    expect(overview.members.map((m) => [m.name, m.role])).toEqual([['Olive Owner', 'OWNER'], ['Sara Ali', 'ADMIN']]);
    expect(overview.seats).toMatchObject({ used: 2, members: 2, invited: 0 });
  });

  it('does not honour an invitation for an address Shopify has not verified, and gives staff nobody invited the default role', async () => {
    const { storeId, ownerActor, staff } = await newStore();
    const { service } = build();
    await service.invite(ownerActor, storeId, { email: 'x@example.com', role: 'ADMIN' }, context);
    const impostor = await auth.provision({
      shop: (await prisma.store.findUniqueOrThrow({ where: { id: storeId } })).myshopifyDomain,
      shopifyUserId: '9',
      apiVersion: '2026-07',
      profile: { id: (await prisma.store.findUniqueOrThrow({ where: { id: storeId } })).shopifyShopId, name: 'Team', myshopifyDomain: (await prisma.store.findUniqueOrThrow({ where: { id: storeId } })).myshopifyDomain, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', primaryDomain: null, enabledPresentmentCurrencies: ['EGP'], createdAt: NOW.toISOString() },
      associatedUser: { id: '9', account_owner: false, collaborator: false, email_verified: false, email: 'x@example.com' },
    });
    userIds.push(impostor.userId);
    expect(impostor.role).toBe('ANALYST');
    expect((await service.overview(storeId)).invitations).toHaveLength(1);
    const other = await staff('3', { email: 'nobody@example.com' });
    userIds.push(other.userId);
    expect(other.role).toBe('ANALYST');
  });

  it('keeps a role someone chose when the person opens the store again', async () => {
    const { storeId, ownerActor, staff } = await newStore();
    const { service } = build();
    const member = await staff('2', { email: 'v@example.com' });
    userIds.push(member.userId);
    await service.changeRole(ownerActor, storeId, member.userId, 'VIEWER');
    const again = await staff('2', { email: 'v@example.com' });
    expect(again.role).toBe('VIEWER');
    expect((await auth.findIdentity(storeId, '2'))?.role).toBe('VIEWER');
  });

  it('removes a person at once: sign-in is refused, AI clients stop, and the seat is free', async () => {
    const { storeId, ownerActor, staff } = await newStore();
    const { service } = build(2);
    const member = await staff('2', { email: 'gone@example.com' });
    userIds.push(member.userId);
    const refresh = await prisma.mcpRefreshToken.create({ data: { tokenHash: randomUUID(), userId: member.userId, storeId, clientId: 'claude', scopes: [], resource: 'r' } });
    const code = await prisma.mcpAuthorizationCode.create({ data: { codeHash: randomUUID(), userId: member.userId, storeId, clientId: 'claude', scopes: [], resource: 'r', codeChallenge: 'c', redirectUri: 'https://x.test', expiresAt: new Date(Date.now() + 60_000) } as never });
    expect((await auth.findIdentity(storeId, '2'))?.disabled).toBe(false);
    await expect(service.invite(ownerActor, storeId, { email: 'next@example.com', role: 'VIEWER' }, context)).rejects.toMatchObject({ code: 'SEAT_LIMIT_REACHED' });

    const result = await service.remove(ownerActor, storeId, member.userId);
    expect(result.revoked.aiTokens).toBe(1);

    expect((await auth.findIdentity(storeId, '2'))?.disabled).toBe(true);
    expect((await prisma.mcpRefreshToken.findUniqueOrThrow({ where: { id: refresh.id } })).revokedAt).not.toBeNull();
    expect((await prisma.mcpAuthorizationCode.findUniqueOrThrow({ where: { id: code.id } })).usedAt).not.toBeNull();
    // The record stays, and opening the store again through a fresh Shopify sign-in does not bring the person back.
    expect((await staff('2', { email: 'gone@example.com' })).disabled).toBe(true);
    const overview = await service.overview(storeId);
    expect(overview.members.find((m) => m.userId === member.userId)).toMatchObject({ status: 'DISABLED', disabledReason: 'REMOVED' });
    expect(overview.seats).toMatchObject({ used: 1, available: 1 });
    await service.invite(ownerActor, storeId, { email: 'next@example.com', role: 'VIEWER' }, context);
  });

  it('lets an Owner restore a removed person, and stops a restore that would exceed the seats', async () => {
    const { storeId, ownerActor, staff } = await newStore();
    const { service } = build(2);
    const member = await staff('2', { email: 'back@example.com' });
    userIds.push(member.userId);
    await service.remove(ownerActor, storeId, member.userId);
    await service.invite(ownerActor, storeId, { email: 'fills@example.com', role: 'VIEWER' }, context);
    await expect(service.restore(ownerActor, storeId, member.userId)).rejects.toMatchObject({ code: 'SEAT_LIMIT_REACHED' });
    const { service: roomy } = build(5);
    expect(await roomy.restore(ownerActor, storeId, member.userId, 'VIEWER')).toMatchObject({ role: 'VIEWER' });
    expect((await auth.findIdentity(storeId, '2'))).toMatchObject({ disabled: false, role: 'VIEWER' });
  });

  it('protects the owner and keeps people from changing themselves, and keeps Admin management with the Owner', async () => {
    const { storeId, owner, ownerActor, staff } = await newStore();
    const { service } = build(10);
    const admin = await staff('2', { email: 'admin@example.com' });
    const second = await staff('3', { email: 'second@example.com' });
    const analyst = await staff('4', { email: 'analyst@example.com' });
    userIds.push(admin.userId, second.userId, analyst.userId);
    await service.changeRole(ownerActor, storeId, admin.userId, 'ADMIN');
    await service.changeRole(ownerActor, storeId, second.userId, 'ADMIN');
    const adminActor: Actor = { userId: admin.userId, role: 'ADMIN' };

    await expect(service.remove(adminActor, storeId, owner.userId)).rejects.toMatchObject({ code: 'OWNER_PROTECTED' });
    await expect(service.remove(ownerActor, storeId, owner.userId)).rejects.toMatchObject({ code: 'SELF_CHANGE' });
    await expect(service.changeRole(adminActor, storeId, admin.userId, 'VIEWER')).rejects.toMatchObject({ code: 'SELF_CHANGE' });
    await expect(service.remove(adminActor, storeId, second.userId)).rejects.toMatchObject({ code: 'OWNER_REQUIRED' });
    await expect(service.changeRole(adminActor, storeId, analyst.userId, 'ADMIN')).rejects.toMatchObject({ code: 'OWNER_REQUIRED' });
    await expect(service.invite(adminActor, storeId, { email: 'new-admin@example.com', role: 'ADMIN' }, context)).rejects.toMatchObject({ code: 'OWNER_REQUIRED' });
    // An Admin can still look after Analysts and Viewers.
    await service.changeRole(adminActor, storeId, analyst.userId, 'VIEWER');
    await service.remove(adminActor, storeId, analyst.userId);
  });

  it('lets the Owner choose who keeps a seat after a downgrade; the rest are disabled and pending invitations released', async () => {
    const { storeId, ownerActor, staff } = await newStore();
    const { service } = build(10);
    const people = [];
    for (const id of ['2', '3', '4']) {
      const m = await staff(id, { email: `p${id}@example.com` });
      userIds.push(m.userId);
      people.push(m);
    }
    await service.invite(ownerActor, storeId, { email: 'pending@example.com', role: 'VIEWER' }, context);
    const { service: downgraded } = build(3);
    await expect(downgraded.applySeatSelection({ userId: people[0]!.userId, role: 'ADMIN' }, storeId, [])).rejects.toMatchObject({ code: 'OWNER_REQUIRED' });
    await expect(downgraded.applySeatSelection(ownerActor, storeId, people.map((p) => p.userId))).rejects.toMatchObject({ code: 'SEAT_SELECTION_TOO_LARGE' });

    const result = await downgraded.applySeatSelection(ownerActor, storeId, [people[1]!.userId]);
    expect(result.disabled.sort()).toEqual([people[0]!.userId, people[2]!.userId].sort());
    expect(result.revokedInvitations).toHaveLength(0);
    const overview = await downgraded.overview(storeId);
    expect(overview.seats).toMatchObject({ limit: 3, used: 3, overLimit: false });
    expect(overview.members.filter((m) => m.status === 'DISABLED').every((m) => m.disabledReason === 'SEAT_LIMIT')).toBe(true);
    expect((await auth.findIdentity(storeId, '2'))?.disabled).toBe(true);
    expect((await auth.findIdentity(storeId, '3'))?.disabled).toBe(false);
  });
});
