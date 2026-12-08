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
  for (const id of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.shippingCostSetting.deleteMany({ where: { storeId: id } });
      await tx.businessBrainHistory.deleteMany({ where: { storeId: id } });
      await tx.businessBrainSection.deleteMany({ where: { storeId: id } });
      await tx.store.delete({ where: { id } });
    });
  }
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

async function setup() {
  const unique = randomUUID();
  const shop = `audit-http-${unique}.myshopify.com`;
  const profile = { id: `gid://shopify/Shop/${unique}`, name: 'Audit HTTP', myshopifyDomain: shop, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', primaryDomain: null, enabledPresentmentCurrencies: ['EGP'], createdAt: new Date().toISOString() };
  const owner = await new ShopifyEmbeddedAuthRepository().provision({ shop, shopifyUserId: '1', apiVersion: '2026-07', profile, associatedUser: { id: '1', account_owner: true, collaborator: false, email_verified: true, email: 'owner@example.com', first_name: 'Olive', last_name: 'Owner' } });
  storeIds.push(owner.storeId);
  userIds.push(owner.userId);
  const token = (userId: string, role: StoreRoleClaim, storeId = owner.storeId) => issueAccessToken(userId, [{ storeId, role }]);
  return { storeId: owner.storeId, owner, token };
}

async function history(storeId: string, bearer: string, expectedAtLeast: number) {
  for (let i = 0; i < 50; i += 1) {
    const res = await request(app).get(`/v1/stores/${storeId}/audit`).set('authorization', bearer);
    if (res.body.items?.length >= expectedAtLeast) return res;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return request(app).get(`/v1/stores/${storeId}/audit`).set('authorization', bearer);
}

describeDatabase('audit history over HTTP (AHM-228)', () => {
  it('records real changes made through the app and shows them to an Owner, newest first', async () => {
    const { storeId, owner, token } = await setup();
    const bearer = `Bearer ${await token(owner.userId, 'OWNER')}`;

    const invited = await request(app).post(`/v1/stores/${storeId}/team/invitations`).set('authorization', bearer).send({ email: 'new.person@example.com', role: 'VIEWER' });
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    const brainEdit = await request(app).put(`/v1/stores/${storeId}/business-brain/brand-voice`).set('authorization', bearer).send({ value: { voice: 'Warm', tone: 'Friendly' } });
    expect(brainEdit.status, JSON.stringify(brainEdit.body)).toBe(200);
    expect((await request(app).put(`/v1/stores/${storeId}/costs/shipping/setting`).set('authorization', bearer).send({ source: 'SHOPIFY_SHIPPING_CHARGE' })).status).toBe(200);
    expect((await request(app).delete(`/v1/stores/${storeId}/team/invitations/${invited.body.invitation.id}`).set('authorization', bearer)).status).toBe(200);
    // Refused and invalid writes leave no entry.
    expect((await request(app).post(`/v1/stores/${storeId}/team/invitations`).set('authorization', bearer).send({ email: 'x@example.com', role: 'OWNER' })).status).toBe(400);

    const res = await history(storeId, bearer, 4);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.items.map((i: { action: string }) => i.action)).toEqual(['team.invitation_cancelled', 'cost.shipping_source_changed', 'brain.edited', 'team.member_invited']);
    const [cancelled, , brain, invite] = res.body.items;
    expect(invite).toMatchObject({ category: 'TEAM', actor: { kind: 'USER', userId: owner.userId, label: 'Olive Owner' }, metadata: { role: 'VIEWER' }, summary: 'Invited someone as viewer' });
    expect(brain).toMatchObject({ target: { type: 'brain_section', id: 'brand-voice' } });
    expect(cancelled.target).toEqual({ type: 'invitation', id: invited.body.invitation.id });
    // The invited person's address and the Brain text are not copied into the history.
    expect(JSON.stringify(res.body)).not.toMatch(/new\.person|Warm|Friendly/);

    const filtered = await request(app).get(`/v1/stores/${storeId}/audit?category=TEAM&limit=1`).set('authorization', bearer);
    expect(filtered.body.items).toHaveLength(1);
    expect(filtered.body.nextCursor).toBeTruthy();
    expect((await request(app).get(`/v1/stores/${storeId}/audit?category=NOPE`).set('authorization', bearer)).status).toBe(400);
  });

  it('shows the history to an Owner and an Admin only, and never to another store', async () => {
    const a = await setup();
    const b = await setup();
    const get = (storeId: string, bearer: string) => request(app).get(`/v1/stores/${storeId}/audit`).set('authorization', bearer);
    const person = randomUUID();
    expect((await get(a.storeId, `Bearer ${await a.token(person, 'ADMIN')}`)).status).toBe(200);
    expect((await get(a.storeId, `Bearer ${await a.token(person, 'ANALYST')}`)).status).toBe(403);
    expect((await get(a.storeId, `Bearer ${await a.token(person, 'VIEWER')}`)).status).toBe(403);
    expect((await request(app).get(`/v1/stores/${a.storeId}/audit`)).status).toBe(401);
    // A token for store B cannot read store A, and A's owner cannot read B.
    expect((await get(a.storeId, `Bearer ${await b.token(b.owner.userId, 'OWNER', b.storeId)}`)).status).toBe(404);
    expect((await get(b.storeId, `Bearer ${await a.token(a.owner.userId, 'OWNER')}`)).status).toBe(404);
    // There is no way to write or delete through the API.
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      expect((await request(app)[method](`/v1/stores/${a.storeId}/audit`).set('authorization', `Bearer ${await a.token(a.owner.userId, 'OWNER')}`).send({})).status, method).toBe(404);
    }
  });

  it('lists the catalogue so a screen can offer filters', async () => {
    const { storeId, owner, token } = await setup();
    const res = await request(app).get(`/v1/stores/${storeId}/audit/catalogue`).set('authorization', `Bearer ${await token(owner.userId, 'OWNER')}`);
    expect(res.status).toBe(200);
    expect(res.body.categories).toContain('CONNECTIONS');
    expect(res.body.actions).toContainEqual({ action: 'shipment.linked', category: 'SHIPMENTS', label: 'Linked a shipment to an order by hand' });
  });
});
