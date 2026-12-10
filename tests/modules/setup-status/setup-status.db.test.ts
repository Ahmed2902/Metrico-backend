import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { app } from '../../../src/app.js';
import { prisma } from '../../../src/lib/prisma.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
import { SetupStatusService } from '../../../src/modules/setup-status/setup-status.service.js';
import { SetupStatusRepository } from '../../../src/modules/setup-status/setup-status.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const NOW = new Date('2026-12-10T10:00:00Z');

afterEach(async () => {
  for (const id of storeIds.splice(0)) {
    await prisma.mcpRefreshToken.deleteMany({ where: { storeId: id } });
    await prisma.courierConnection.deleteMany({ where: { storeId: id } });
    await prisma.adConnection.deleteMany({ where: { storeId: id } });
    await prisma.businessBrainHistory.deleteMany({ where: { storeId: id } });
    await prisma.businessBrainSection.deleteMany({ where: { storeId: id } });
    await prisma.syncRun.deleteMany({ where: { shopifyConnection: { storeId: id } } });
    await prisma.shopifyConnection.deleteMany({ where: { storeId: id } });
    await prisma.store.delete({ where: { id } });
  }
});

type Costs = { shipping: { confirmed: boolean }; gateways: Array<{ hasRule: boolean; actualFeesApply: boolean }>; coverage: { unitCoverage: number | null; unitsKnown: number; units: number } };
const stubs = (c: Costs) =>
  ({
    shipping: { getSetting: async () => ({ confirmed: c.shipping.confirmed }) },
    fees: { gateways: async () => ({ gateways: c.gateways }) },
    cogs: { coverage: async () => c.coverage },
  }) as never;
const fresh: Costs = { shipping: { confirmed: false }, gateways: [], coverage: { unitCoverage: null, unitsKnown: 0, units: 0 } };
const done: Costs = { shipping: { confirmed: true }, gateways: [{ hasRule: true, actualFeesApply: false }, { hasRule: false, actualFeesApply: true }], coverage: { unitCoverage: 0.9, unitsKnown: 90, units: 100 } };

async function newStore() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Setup', myshopifyDomain: `setup-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  return store.id;
}
const service = (costs: Costs) => new SetupStatusService(new SetupStatusRepository(), () => NOW, stubs(costs));
const statusOf = (r: Awaited<ReturnType<SetupStatusService['read']>>) => Object.fromEntries(r.steps.map((s) => [s.id, s.status]));

async function connectShopify(storeId: string, finished: boolean) {
  const connection = await prisma.shopifyConnection.create({ data: { storeId, status: 'ACTIVE', accessTokenCiphertext: 'x', scopes: [], apiVersion: '2026-07' } });
  if (finished) await prisma.syncRun.create({ data: { provider: 'SHOPIFY', shopifyConnectionId: connection.id, resourceType: 'orders', apiVersion: '2026-07', status: 'SUCCEEDED', finishedAt: new Date('2026-12-09T10:00:00Z') } });
}

describeDatabase('first-run setup status with a real database (AHM-238)', () => {
  it('a fresh store has everything to do, nothing is reported done, and what cannot be judged waits with a reason', async () => {
    const storeId = await newStore();
    const result = await service(fresh).read(storeId);
    expect(statusOf(result)).toEqual({ first_sync: 'TODO', shipping_source: 'TODO', payment_fees: 'WAITING', cost_coverage: 'WAITING', brain_basics: 'TODO', ad_platform: 'TODO', courier: 'TODO', ai_client: 'TODO' });
    expect(result.complete).toBe(false);
    expect(result.steps.every((s) => s.status === 'DONE' || s.reason)).toBe(true);
    expect(result.outstanding).not.toContain('courier');
  });

  it('first sync is waiting while Shopify is connected but nothing has finished, then done', async () => {
    const storeId = await newStore();
    await connectShopify(storeId, false);
    expect(statusOf(await service(fresh).read(storeId)).first_sync).toBe('WAITING');
    await prisma.shopifyConnection.update({ where: { storeId }, data: { lastSyncedAt: NOW } });
    expect(statusOf(await service(fresh).read(storeId)).first_sync).toBe('DONE');
  });

  it('judges payment fees and product costs from the numbers, never reporting a missing figure as done or as 0', async () => {
    const storeId = await newStore();
    await connectShopify(storeId, true);
    const partial = await service({ shipping: { confirmed: true }, gateways: [{ hasRule: true, actualFeesApply: false }, { hasRule: false, actualFeesApply: false }], coverage: { unitCoverage: 0.5, unitsKnown: 5, units: 10 } }).read(storeId);
    expect(statusOf(partial)).toMatchObject({ shipping_source: 'DONE', payment_fees: 'TODO', cost_coverage: 'TODO' });
    expect(partial.steps.find((s) => s.id === 'payment_fees')).toMatchObject({ progress: { have: 1, total: 2 } });
    expect(partial.steps.find((s) => s.id === 'cost_coverage')?.reason).toContain('50%');
    expect(statusOf(await service(done).read(storeId))).toMatchObject({ payment_fees: 'DONE', cost_coverage: 'DONE' });
    expect(statusOf(await service({ ...done, coverage: { unitCoverage: 0.8, unitsKnown: 8, units: 10 } }).read(storeId)).cost_coverage).toBe('DONE');
  });

  it('brain basics need goals and brand voice; ad platform, courier and AI client follow the real connections', async () => {
    const storeId = await newStore();
    const userId = randomUUID();
    await prisma.businessBrainSection.create({ data: { storeId, section: 'GOALS', value: {}, version: 1 } });
    const goalsOnly = (await service(fresh).read(storeId)).steps.find((s) => s.id === 'brain_basics')!;
    expect(goalsOnly).toMatchObject({ status: 'TODO', progress: { have: 1, total: 2 } });
    expect(goalsOnly.reason).toContain('brand voice');
    await prisma.businessBrainSection.create({ data: { storeId, section: 'BRAND_VOICE', value: {}, version: 1 } });
    await prisma.businessBrainSection.create({ data: { storeId, section: 'NOTES', value: {}, version: 0 } });
    await prisma.adConnection.create({ data: { storeId, provider: 'META', status: 'ACTIVE', accessTokenCiphertext: 'x', apiVersion: 'v1' } });
    await prisma.courierConnection.create({ data: { storeId, provider: 'BOSTA', status: 'ACTIVE', credentialCiphertext: 'x' } });
    await prisma.mcpRefreshToken.create({ data: { tokenHash: randomUUID(), userId, storeId, clientId: 'claude', scopes: [], resource: 'r' } });
    const result = statusOf(await service(fresh).read(storeId));
    expect(result).toMatchObject({ brain_basics: 'DONE', ad_platform: 'DONE', courier: 'DONE', ai_client: 'DONE' });
    await prisma.mcpRefreshToken.updateMany({ where: { storeId }, data: { revokedAt: NOW } });
    expect(statusOf(await service(fresh).read(storeId)).ai_client).toBe('TODO');
  });

  it('a skipped step counts as done for the checklist, can be undone, and the first sync cannot be skipped', async () => {
    const storeId = await newStore();
    await connectShopify(storeId, true);
    const svc = service({ ...done, shipping: { confirmed: false } });
    await expect(svc.skip(storeId, 'first_sync', null)).rejects.toMatchObject({ code: 'SETUP_STEP_NOT_SKIPPABLE' });
    const skipped = await svc.skip(storeId, 'shipping_source', null);
    expect(statusOf(skipped).shipping_source).toBe('SKIPPED');
    expect(skipped.outstanding).not.toContain('shipping_source');
    expect(statusOf(await svc.unskip(storeId, 'shipping_source')).shipping_source).toBe('TODO');
  });

  it('is complete when every required step is done or skipped, whatever the optional courier says', async () => {
    const storeId = await newStore();
    const userId = randomUUID();
    await connectShopify(storeId, true);
    await prisma.businessBrainSection.createMany({ data: [{ storeId, section: 'GOALS', value: {}, version: 1 }, { storeId, section: 'BRAND_VOICE', value: {}, version: 2 }] });
    await prisma.mcpRefreshToken.create({ data: { tokenHash: randomUUID(), userId, storeId, clientId: 'claude', scopes: [], resource: 'r' } });
    const svc = service(done);
    expect((await svc.read(storeId)).outstanding).toEqual(['ad_platform']);
    const finished = await svc.skip(storeId, 'ad_platform', null);
    expect(finished.complete).toBe(true);
    expect(statusOf(finished).courier).toBe('TODO');
  });

  it('serves the checklist to any member and lets only Owners and Admins skip a step', async () => {
    const storeId = await newStore();
    const bearer = async (role: 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER') => `Bearer ${await issueAccessToken(randomUUID(), [{ storeId, role }])}`;
    const read = await request(app).get(`/v1/stores/${storeId}/setup`).set('authorization', await bearer('VIEWER'));
    expect(read.status).toBe(200);
    expect(read.body.steps).toHaveLength(8);
    expect((await request(app).post(`/v1/stores/${storeId}/setup/steps/ad_platform/skip`).set('authorization', await bearer('ANALYST'))).status).toBe(403);
    expect((await request(app).post(`/v1/stores/${storeId}/setup/steps/nonsense/skip`).set('authorization', await bearer('OWNER'))).status).toBe(400);
    const skipped = await request(app).post(`/v1/stores/${storeId}/setup/steps/ad_platform/skip`).set('authorization', await bearer('ADMIN'));
    expect(skipped.status).toBe(200);
    expect(skipped.body.steps.find((s: { id: string }) => s.id === 'ad_platform').status).toBe('SKIPPED');
  });
});
