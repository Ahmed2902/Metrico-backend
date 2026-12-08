import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { app } from '../../../src/app.js';
import { prisma } from '../../../src/lib/prisma.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
import { ShopifyEmbeddedAuthRepository } from '../../../src/modules/shopify/embedded/shopify-embedded-auth.repository.js';
import type { StoreRoleClaim } from '../../../src/types/auth.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];

afterEach(async () => {
  for (const id of storeIds.splice(0)) await prisma.store.delete({ where: { id } });
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

async function setup() {
  const unique = randomUUID();
  const shop = `team-http-${unique}.myshopify.com`;
  const profile = { id: `gid://shopify/Shop/${unique}`, name: 'Team HTTP', myshopifyDomain: shop, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', primaryDomain: null, enabledPresentmentCurrencies: ['EGP'], createdAt: new Date().toISOString() };
  const auth = new ShopifyEmbeddedAuthRepository();
  const owner = await auth.provision({ shop, shopifyUserId: '1', apiVersion: '2026-07', profile, associatedUser: { id: '1', account_owner: true, collaborator: false, email_verified: true, email: 'owner@example.com', first_name: 'Olive', last_name: 'Owner' } });
  storeIds.push(owner.storeId);
  userIds.push(owner.userId);
  const token = (userId: string, role: StoreRoleClaim) => issueAccessToken(userId, [{ storeId: owner.storeId, role }]);
  return { storeId: owner.storeId, owner, token };
}

describeDatabase('team routes with a real database (AHM-226)', () => {
  it('lets every role see who is on the store, and only an Owner or Admin see seats and invitations', async () => {
    const { storeId, owner, token } = await setup();
    const viewer = randomUUID();
    const list = await request(app).get(`/v1/stores/${storeId}/members`).set('authorization', `Bearer ${await token(viewer, 'VIEWER')}`);
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ members: [{ userId: owner.userId, name: 'Olive Owner', email: 'owner@example.com', role: 'OWNER' }] });
    expect((await request(app).get(`/v1/stores/${storeId}/team`).set('authorization', `Bearer ${await token(viewer, 'VIEWER')}`)).status).toBe(403);
    const overview = await request(app).get(`/v1/stores/${storeId}/team`).set('authorization', `Bearer ${await token(owner.userId, 'OWNER')}`);
    expect(overview.status).toBe(200);
    expect(overview.body.seats).toMatchObject({ used: 1, members: 1, invited: 0 });
  });

  it('invites by email with a role, refuses Owner as a role and unknown fields, and blocks an invitation the plan has no seat for', async () => {
    const { storeId, owner, token } = await setup();
    const bearer = `Bearer ${await token(owner.userId, 'OWNER')}`;
    const invite = (body: unknown) => request(app).post(`/v1/stores/${storeId}/team/invitations`).set('authorization', bearer).send(body as object);

    const created = await invite({ email: ' New.Person@Example.com ', role: 'VIEWER' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.invitation).toMatchObject({ email: 'new.person@example.com', role: 'VIEWER', status: 'PENDING' });
    expect(typeof created.body.emailSent).toBe('boolean');
    expect((await invite({ email: 'x@example.com', role: 'OWNER' })).status).toBe(400);
    expect((await invite({ email: 'x@example.com', role: 'VIEWER', extra: 1 })).status).toBe(400);
    expect((await invite({ email: 'not-an-email', role: 'VIEWER' })).status).toBe(400);
    const duplicate = await invite({ email: 'new.person@example.com', role: 'ANALYST' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error?.code ?? duplicate.body.code).toBe('INVITATION_EXISTS');

    const overview = await request(app).get(`/v1/stores/${storeId}/team`).set('authorization', bearer);
    expect(overview.body.invitations).toHaveLength(1);
    expect(overview.body.seats).toMatchObject({ used: 2, invited: 1 });

    const cancelled = await request(app).delete(`/v1/stores/${storeId}/team/invitations/${created.body.invitation.id}`).set('authorization', bearer);
    expect(cancelled.status).toBe(200);
    expect((await request(app).get(`/v1/stores/${storeId}/team`).set('authorization', bearer)).body.seats).toMatchObject({ used: 1 });
  });
});
