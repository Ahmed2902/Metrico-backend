import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ShopifyEmbeddedAuthRepository } from '../../../src/modules/shopify/embedded/shopify-embedded-auth.repository.js';
import { describeAlert, type SyncAlertEmail } from '../../../src/modules/sync-alerts/sync-alerts.email.js';
import { SyncAlertsRepository } from '../../../src/modules/sync-alerts/sync-alerts.repository.js';
import { SyncAlertsService } from '../../../src/modules/sync-alerts/sync-alerts.service.js';
import { INTEGRATION_DAILY_CAP_BYTES } from '../../../src/modules/usage-budget/index.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];
const NOW = new Date('2026-12-08T10:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

afterEach(async () => {
  for (const id of storeIds.splice(0)) {
    await prisma.syncRun.deleteMany({ where: { adConnection: { storeId: id } } });
    await prisma.adConnection.deleteMany({ where: { storeId: id } });
    await prisma.shopifyConnection.deleteMany({ where: { storeId: id } });
    await prisma.courierConnection.deleteMany({ where: { storeId: id } });
    await prisma.store.delete({ where: { id } }).catch(() => undefined);
  }
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

async function makeStore(options: { shopifyStatus?: 'ACTIVE' | 'REAUTH_REQUIRED' | 'UNINSTALLED'; shopifySyncedAt?: Date | null } = {}) {
  const unique = randomUUID();
  const shop = `alerts-${unique}.myshopify.com`;
  const profile = { id: `gid://shopify/Shop/${unique}`, name: `Shop ${unique.slice(0, 6)}`, myshopifyDomain: shop, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', primaryDomain: null, enabledPresentmentCurrencies: ['EGP'], createdAt: new Date().toISOString() };
  const owner = await new ShopifyEmbeddedAuthRepository().provision({ shop, shopifyUserId: '1', apiVersion: '2026-07', profile, associatedUser: { id: '1', account_owner: true, collaborator: false, email_verified: true, email: `owner-${unique}@example.com`, first_name: 'Olive', last_name: 'Owner' } });
  storeIds.push(owner.storeId);
  userIds.push(owner.userId);
  await prisma.shopifyConnection.upsert({ where: { storeId: owner.storeId }, create: { storeId: owner.storeId, status: options.shopifyStatus ?? 'ACTIVE', accessTokenCiphertext: 'x', scopes: [], apiVersion: '2026-07', installedAt: hoursAgo(500), lastSyncedAt: options.shopifySyncedAt === undefined ? hoursAgo(1) : options.shopifySyncedAt }, update: { status: options.shopifyStatus ?? 'ACTIVE', lastSyncedAt: options.shopifySyncedAt === undefined ? hoursAgo(1) : options.shopifySyncedAt } });
  return { storeId: owner.storeId, ownerEmail: `owner-${unique}@example.com`, shop };
}

function service(sent: SyncAlertEmail[], options: { fail?: boolean; operator?: string; bytes?: Record<string, number> } = {}) {
  return new SyncAlertsService(
    new SyncAlertsRepository(),
    { todayByProvider: async () => ({ day: '2026-12-08', providers: Object.entries(options.bytes ?? {}).map(([provider, bytes]) => ({ provider, bytes })) }) as never },
    async (email) => {
      if (options.fail) throw new Error('mail is down');
      sent.push(email);
    },
    () => options.operator,
  );
}
const mine = (sent: SyncAlertEmail[], storeId: string, shop: string) => sent.filter((e) => e.myshopifyDomain === shop && storeId);

describeDatabase('sync alert emails (AHM-229)', () => {
  it('tells Owners and Admins about a stale connection, once a day', async () => {
    const { storeId, ownerEmail, shop } = await makeStore({ shopifySyncedAt: hoursAgo(27) });
    const sent: SyncAlertEmail[] = [];
    const first = await service(sent).processDaily(NOW);
    expect(first.emailsSent).toBeGreaterThanOrEqual(1);
    const emails = mine(sent, storeId, shop);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ to: ownerEmail, alerts: [{ provider: 'SHOPIFY', condition: 'STALE' }], operator: false });
    expect(describeAlert(emails[0]!.alerts[0]!).headline).toBe('Shopify has not synced for over 26 hours');

    // The same day again sends nothing; the next day sends it again while it is still wrong.
    await service(sent).processDaily(new Date(NOW.getTime() + 3_600_000));
    expect(mine(sent, storeId, shop)).toHaveLength(1);
    await service(sent).processDaily(new Date(NOW.getTime() + 24 * 3_600_000));
    expect(mine(sent, storeId, shop)).toHaveLength(2);
    expect(await prisma.syncAlertNotice.count({ where: { storeId } })).toBe(2);
  });

  it('does not alert a healthy store, a store that has never synced, or one that was uninstalled', async () => {
    const healthy = await makeStore();
    const fresh = await makeStore({ shopifySyncedAt: null });
    const gone = await makeStore({ shopifyStatus: 'UNINSTALLED', shopifySyncedAt: hoursAgo(100) });
    const sent: SyncAlertEmail[] = [];
    await service(sent).processDaily(NOW);
    for (const store of [healthy, fresh, gone]) expect(mine(sent, store.storeId, store.shop)).toHaveLength(0);
  });

  it('alerts a connection that needs reconnecting once, not as stale as well', async () => {
    const { storeId, shop } = await makeStore({ shopifyStatus: 'REAUTH_REQUIRED', shopifySyncedAt: hoursAgo(80) });
    const sent: SyncAlertEmail[] = [];
    await service(sent).processDaily(NOW);
    expect(mine(sent, storeId, shop)[0]!.alerts).toEqual([{ provider: 'SHOPIFY', condition: 'REAUTH_REQUIRED' }]);
  });

  it('alerts an ad platform over its daily budget and one whose last import failed, in one email', async () => {
    const { storeId, shop } = await makeStore();
    const meta = await prisma.adConnection.create({ data: { storeId, provider: 'META', accessTokenCiphertext: 'x', scopes: [], apiVersion: 'v26.0', status: 'ACTIVE', lastSyncedAt: hoursAgo(2) } });
    const tiktok = await prisma.adConnection.create({ data: { storeId, provider: 'TIKTOK', accessTokenCiphertext: 'x', scopes: [], apiVersion: 'v1.3', status: 'ACTIVE', lastSyncedAt: hoursAgo(2) } });
    await prisma.syncRun.create({ data: { provider: 'META', adConnectionId: meta.id, resourceType: 'insights', apiVersion: 'v26.0', status: 'SUCCEEDED' } });
    await prisma.syncRun.create({ data: { provider: 'TIKTOK', adConnectionId: tiktok.id, resourceType: 'insights', apiVersion: 'v1.3', status: 'SUCCEEDED', createdAt: hoursAgo(5) } });
    await prisma.syncRun.create({ data: { provider: 'TIKTOK', adConnectionId: tiktok.id, resourceType: 'insights', apiVersion: 'v1.3', status: 'FAILED', lastError: 'secret details', createdAt: hoursAgo(1) } });
    // A run still going does not hide the failure before it.
    await prisma.syncRun.create({ data: { provider: 'TIKTOK', adConnectionId: tiktok.id, resourceType: 'insights', apiVersion: 'v1.3', status: 'RUNNING' } });
    const sent: SyncAlertEmail[] = [];
    await service(sent, { bytes: { META: INTEGRATION_DAILY_CAP_BYTES } }).processDaily(NOW);
    const emails = mine(sent, storeId, shop);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.alerts).toEqual(expect.arrayContaining([{ provider: 'META', condition: 'BUDGET_PAUSED' }, { provider: 'TIKTOK', condition: 'IMPORT_FAILED' }]));
    expect(emails[0]!.alerts).toHaveLength(2);
    expect(JSON.stringify(emails)).not.toContain('secret details');
  });

  it('sends to Owners and Admins only, never to Analysts, Viewers or someone who was removed, and copies the operator', async () => {
    const { storeId, ownerEmail, shop } = await makeStore({ shopifySyncedAt: hoursAgo(30) });
    const add = async (role: 'ADMIN' | 'ANALYST' | 'VIEWER', email: string, disabled = false) => {
      const user = await prisma.user.create({ data: { email } });
      userIds.push(user.id);
      await prisma.storeMembership.create({ data: { storeId, userId: user.id, role, ...(disabled ? { disabledAt: new Date() } : {}) } });
    };
    await add('ADMIN', `admin-${randomUUID()}@example.com`);
    await add('ANALYST', 'analyst@example.com');
    await add('VIEWER', 'viewer@example.com');
    await add('ADMIN', 'removed-admin@example.com', true);
    const sent: SyncAlertEmail[] = [];
    await service(sent, { operator: 'Ops@Example.com' }).processDaily(NOW);
    const emails = mine(sent, storeId, shop);
    const to = emails.map((e) => e.to);
    expect(to).toContain(ownerEmail);
    expect(to.filter((a) => a.startsWith('admin-'))).toHaveLength(1);
    expect(to).toContain('ops@example.com');
    for (const excluded of ['analyst@example.com', 'viewer@example.com', 'removed-admin@example.com']) expect(to).not.toContain(excluded);
    expect(emails.find((e) => e.to === 'ops@example.com')!.operator).toBe(true);
    expect(emails.filter((e) => !e.operator)).toHaveLength(2);
  });

  it('takes the notice back when nobody could be emailed, so the next run tries again', async () => {
    const { storeId, shop } = await makeStore({ shopifySyncedAt: hoursAgo(30) });
    const failing: SyncAlertEmail[] = [];
    const run = await service(failing, { fail: true }).processDaily(NOW);
    expect(run.emailsFailed).toBeGreaterThanOrEqual(1);
    expect(await prisma.syncAlertNotice.count({ where: { storeId } })).toBe(0);
    const sent: SyncAlertEmail[] = [];
    await service(sent).processDaily(NOW);
    expect(mine(sent, storeId, shop)).toHaveLength(1);
  });

  it('does not claim the day when there is nobody to email', async () => {
    const { storeId } = await makeStore({ shopifySyncedAt: hoursAgo(30) });
    await prisma.storeMembership.updateMany({ where: { storeId }, data: { disabledAt: new Date() } });
    const sent: SyncAlertEmail[] = [];
    await service(sent).processDaily(NOW);
    expect(await prisma.syncAlertNotice.count({ where: { storeId } })).toBe(0);
  });
});
