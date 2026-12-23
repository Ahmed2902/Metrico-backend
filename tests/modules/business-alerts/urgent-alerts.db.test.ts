import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { app } from '../../../src/app.js';
import { prisma } from '../../../src/lib/prisma.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
import type { UrgentAlertInput } from '../../../src/modules/business-alerts/urgent-alert-rules.js';
import { UrgentAlertsRepository } from '../../../src/modules/business-alerts/urgent-alerts.repository.js';
import { readUrgentInput, UrgentAlertsService } from '../../../src/modules/business-alerts/urgent-alerts.service.js';
import { ShopifyEmbeddedAuthRepository } from '../../../src/modules/shopify/embedded/shopify-embedded-auth.repository.js';
import type { StoreRoleClaim } from '../../../src/types/auth.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];
afterEach(async () => {
  for (const id of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.store.delete({ where: { id } });
    });
  }
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

async function mkStore() {
  const unique = randomUUID();
  const shop = `urgent-${unique}.myshopify.com`;
  const profile = { id: `gid://shopify/Shop/${unique}`, name: 'Urgent', myshopifyDomain: shop, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', primaryDomain: null, enabledPresentmentCurrencies: ['EGP'], createdAt: new Date().toISOString() };
  const owner = await new ShopifyEmbeddedAuthRepository().provision({ shop, shopifyUserId: '1', apiVersion: '2026-07', profile, associatedUser: { id: '1', account_owner: true, collaborator: false, email_verified: true, email: `${unique}@example.com`, first_name: 'O', last_name: 'O' } });
  storeIds.push(owner.storeId);
  userIds.push(owner.userId);
  return { id: owner.storeId, userId: owner.userId, row: { id: owner.storeId, name: 'Urgent', myshopifyDomain: shop, ianaTimezone: 'Africa/Cairo' } };
}
const input = (day: string): UrgentAlertInput => ({ day, week: 'W', spendToday: null, funds: null, refusals: { courierConnected: true, today: 9, dailyAverage: 2, averageOverDays: 30 }, guardrails: null });

function service(row: { id: string }, over: { fail?: () => boolean; broken?: () => boolean } = {}) {
  const sent: string[][] = [];
  const repository = new UrgentAlertsRepository();
  vi.spyOn(repository, 'storeBatch').mockResolvedValue([row] as never);
  const run = new UrgentAlertsService(
    repository,
    { recipients: async () => [{ userId: 'u', name: null, email: 'owner@example.com' }] } as never,
    async (mail) => { if (over.fail?.()) throw new Error('mail down'); sent.push(mail.alerts.map((a) => a.dedupeKey)); },
    async () => true,
    async (_s, _tz, now) => { if (over.broken?.()) throw new Error('read failed'); return input(now.toISOString().slice(0, 10)); },
    async () => undefined,
  );
  return { run, sent };
}
// Cairo is UTC+2 in December.
const at = (iso: string) => new Date(iso);

describeDatabase('urgent alerts with a real database', () => {
  it('sends once a day, however many hourly runs or workers there are', async () => {
    const { row } = await mkStore();
    const { run, sent } = service(row);
    await Promise.all([run.processHourly(at('2026-12-23T10:05:00Z')), run.processHourly(at('2026-12-23T10:05:00Z'))]);
    await run.processHourly(at('2026-12-23T11:05:00Z'));
    expect(sent).toEqual([['REFUSALS|2026-12-23']]);
    await run.processHourly(at('2026-12-24T10:05:00Z'));
    expect(sent).toHaveLength(2);
  });

  it('holds back in quiet hours and sends with the first run after, even if that read fails', async () => {
    const { row } = await mkStore();
    let broken = false;
    const { run, sent } = service(row, { broken: () => broken });
    await run.processHourly(at('2026-12-23T21:05:00Z')); // 23:05
    await run.processHourly(at('2026-12-23T21:55:00Z'));
    expect(sent).toEqual([]);
    broken = true;
    await run.processHourly(at('2026-12-24T05:05:00Z')); // 07:05
    expect(sent).toEqual([]);
    await run.processHourly(at('2026-12-24T06:05:00Z')); // 08:05
    expect(sent).toEqual([['REFUSALS|2026-12-23']]);
  });

  it('tries again after a failed send, and gives up after a day', async () => {
    const { id, row } = await mkStore();
    let fail = true;
    const { run, sent } = service(row, { fail: () => fail });
    await run.processHourly(at('2026-12-23T10:05:00Z'));
    fail = false;
    await run.processHourly(at('2026-12-23T11:05:00Z'));
    expect(sent).toHaveLength(1);
    fail = true;
    await run.processHourly(at('2026-12-24T10:05:00Z'));
    fail = false;
    await run.processHourly(at('2026-12-25T11:05:00Z'));
    expect(sent.at(-1)).toEqual(['REFUSALS|2026-12-25']);
    expect((await prisma.urgentAlert.findMany({ where: { storeId: id }, orderBy: { createdAt: 'asc' } })).map((a) => a.status)).toEqual(['SENT', 'EXPIRED', 'SENT']);
  });

  it('does not send a type the store turned off, also when it was already waiting', async () => {
    const { id, row } = await mkStore();
    const { run, sent } = service(row);
    await run.processHourly(at('2026-12-23T21:05:00Z'));
    await new UrgentAlertsRepository().saveSettings(id, { refusals: false }, null);
    await run.processHourly(at('2026-12-24T08:05:00Z'));
    expect(sent).toEqual([]);
  });

  it('reads a new store without claiming anything', async () => {
    const { id } = await mkStore();
    const read = await readUrgentInput(id, 'Africa/Cairo', new Date());
    expect(read).toMatchObject({ funds: [], refusals: { courierConnected: false, today: null }, spendToday: { totalSpend: null, withoutOrders: [] } });
  });

  it('lets owners change the settings, checks them, and keeps money from a Viewer', async () => {
    const a = await mkStore();
    const b = await mkStore();
    const bearer = async (role: StoreRoleClaim) => `Bearer ${await issueAccessToken(a.userId, [{ storeId: a.id, role }])}`;
    const [owner, viewerToken] = [await bearer('OWNER'), await bearer('VIEWER')];
    const url = `/v1/stores/${a.id}/urgent-alerts`;
    const saved = await request(app).put(`${url}/settings`).set('authorization', owner).send({ adFunds: false, quietFromHour: 22 });
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toEqual({ adsNoOrders: true, adFunds: false, refusals: true, guardrails: true, quietFromHour: 22, quietToHour: 8 });
    expect((await request(app).put(`${url}/settings`).set('authorization', owner).send({ quietToHour: 24 })).status).toBe(400);
    expect((await request(app).put(`${url}/settings`).set('authorization', owner).send({})).status).toBe(400);
    expect((await request(app).get(`/v1/stores/${b.id}/urgent-alerts`).set('authorization', owner)).status).toBe(404);
    await prisma.urgentAlert.createMany({ data: (['AD_FUNDS', 'REFUSALS'] as const).map((type) => ({ storeId: a.id, type, dedupeKey: type, headline: 'h', detail: '500 EGP', screen: 'Ads' })) });
    expect((await request(app).get(url).set('authorization', owner)).body.recent).toHaveLength(2);
    await prisma.storeMembership.updateMany({ where: { storeId: a.id }, data: { role: 'VIEWER' } });
    const viewer = await request(app).get(url).set('authorization', viewerToken);
    expect(viewer.body.settings).toMatchObject({ adsNoOrders: true, adFunds: false });
    expect(viewer.body.recentRestricted).toBe(true);
    expect(viewer.body.recent.map((r: { type: string }) => r.type)).toEqual(['REFUSALS']);
    expect((await request(app).put(`${url}/settings`).set('authorization', viewerToken).send({ adFunds: true })).status).toBe(403);
  });
});
