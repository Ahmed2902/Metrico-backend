import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { AUDIT_ACTIONS, ROUTE_RULES, matchRule, type AuditAction } from '../../../src/modules/audit/audit.catalogue.js';
import { recordAudit } from '../../../src/modules/audit/audit.middleware.js';
import { redactMetadata } from '../../../src/modules/audit/audit.redact.js';
import { auditService } from '../../../src/modules/audit/audit.service.js';
import { ShopifyEmbeddedAuthRepository } from '../../../src/modules/shopify/embedded/shopify-embedded-auth.repository.js';
import { ShopifyPrivacyPurgeRepository } from '../../../src/modules/shopify/privacy/shopify-privacy-purge.repository.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];

afterEach(async () => {
  for (const id of storeIds.splice(0)) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('metrico.privacy_purge', 'on', true)`;
      await tx.store.delete({ where: { id } }).catch(() => undefined);
    });
  }
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

async function makeStore() {
  const unique = randomUUID();
  const shop = `audit-${unique}.myshopify.com`;
  const profile = { id: `gid://shopify/Shop/${unique}`, name: 'Audit', myshopifyDomain: shop, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo', primaryDomain: null, enabledPresentmentCurrencies: ['EGP'], createdAt: new Date().toISOString() };
  const owner = await new ShopifyEmbeddedAuthRepository().provision({ shop, shopifyUserId: '1', apiVersion: '2026-07', profile, associatedUser: { id: '1', account_owner: true, collaborator: false, email_verified: true, email: 'owner@example.com', first_name: 'Olive', last_name: 'Owner' } });
  storeIds.push(owner.storeId);
  userIds.push(owner.userId);
  return { storeId: owner.storeId, userId: owner.userId, shop };
}

/** A sample request path for a rule: its pattern with each named group filled in. */
function samplePath(pattern: RegExp): string {
  return pattern.source
    .replace(/^\^|\$$/g, '')
    .replace(/\\\//g, '/')
    .replace(/\(\?<\w+>([^)]*)\)/g, (_m, body: string) => (body.includes('|') ? body.split('|')[0]! : body.startsWith('[') ? 'abc-123' : body));
}

describe('audit catalogue', () => {
  it('has a sample path that matches its own rule, and every rule names a catalogued action', () => {
    for (const rule of ROUTE_RULES) {
      const found = matchRule(rule.method, samplePath(rule.pattern));
      expect(found?.rule.action, `${rule.method} ${rule.pattern}`).toBe(rule.action);
      expect(AUDIT_ACTIONS[rule.action]).toBeDefined();
      if (rule.target) expect(found!.groups[rule.target.group], `${rule.pattern} target`).toBeTruthy();
    }
  });

  it('covers every action the issue lists, from a route rule or a direct write', () => {
    const direct: AuditAction[] = ['connection.connected', 'connection.uninstalled', 'billing.subscription_updated'];
    const fromRoutes = new Set(ROUTE_RULES.map((rule) => rule.action));
    for (const action of Object.keys(AUDIT_ACTIONS) as AuditAction[]) {
      expect(fromRoutes.has(action) || direct.includes(action), action).toBe(true);
    }
    const categories = new Set(Object.values(AUDIT_ACTIONS).map((a) => a.category));
    for (const category of ['CONNECTIONS', 'COSTS', 'BRAIN', 'TEAM', 'SHIPMENTS', 'SHARING', 'AI', 'BILLING']) expect(categories.has(category as never), category).toBe(true);
  });

  it('never matches a read or an unlisted write', () => {
    expect(matchRule('GET', '/costs/shipping/setting')).toBeNull();
    expect(matchRule('POST', '/integrations/meta/sync')).toBeNull();
    expect(matchRule('PUT', '/costs/shipping/setting/extra')).toBeNull();
  });
});

describe('audit redaction', () => {
  it('drops credentials, contact details and customer fields wherever they appear, and caps what is kept', () => {
    const result = redactMetadata({
      role: 'ADMIN',
      accessToken: 'shpat_x',
      nested: { clientSecret: 's', keep: 1, deeper: { apiKey: 'k', ok: true } },
      email: 'a@b.com',
      customerName: 'Sam',
      rawPayload: { a: 1 },
      list: ['a', 'b'],
      long: 'x'.repeat(500),
    });
    expect(result).toEqual({ role: 'ADMIN', nested: { keep: 1, deeper: { ok: true } }, list: ['a', 'b'], long: `${'x'.repeat(200)}…` });
    expect(JSON.stringify(result)).not.toMatch(/shpat|a@b\.com|Sam/);
    expect(redactMetadata(null)).toBeNull();
    expect(redactMetadata('text')).toBeNull();
    expect(redactMetadata({ password: 'p' })).toBeNull();
  });
});

describeDatabase('audit history with a real database (AHM-228)', () => {
  it('records who did what with the person’s name, and marks a worker action as SYSTEM', async () => {
    const { storeId, userId } = await makeStore();
    await auditService.record({ storeId, action: 'brain.edited', actorUserId: userId, targetType: 'brain_section', targetId: 'goals', metadata: { section: 'GOALS', accessToken: 'leak' } });
    await auditService.record({ storeId, action: 'connection.uninstalled', summary: 'The Shopify app was uninstalled' });
    const { items } = await auditService.list(storeId, { limit: 50 });
    expect(items).toHaveLength(2);
    const [system, user] = items;
    expect(user).toMatchObject({ action: 'brain.edited', category: 'BRAIN', actor: { kind: 'USER', userId, label: 'Olive Owner' }, target: { type: 'brain_section', id: 'goals' }, metadata: { section: 'GOALS' } });
    expect(system).toMatchObject({ action: 'connection.uninstalled', actor: { kind: 'SYSTEM', userId: null, label: null }, summary: 'The Shopify app was uninstalled' });
    expect(JSON.stringify(items)).not.toContain('leak');
  });

  it('writes a retried operation once when it has an idempotency key', async () => {
    const { storeId, userId } = await makeStore();
    const entry = { storeId, action: 'team.role_changed' as const, actorUserId: userId, idempotencyKey: 'PATCH:/team/members/x:retry-1' };
    expect(await auditService.record(entry)).toBe(true);
    expect(await auditService.record(entry)).toBe(false);
    expect(await auditService.record({ ...entry, idempotencyKey: 'PATCH:/team/members/x:retry-2' })).toBe(true);
    expect((await auditService.list(storeId, { limit: 50 })).items).toHaveLength(2);
  });

  it('keeps each store’s history to itself and pages newest first with filters', async () => {
    const a = await makeStore();
    const b = await makeStore();
    for (let i = 0; i < 5; i += 1) await auditService.record({ storeId: a.storeId, action: i % 2 ? 'brain.edited' : 'cost.shipping_source_changed', actorUserId: a.userId, summary: `entry ${i}` });
    await auditService.record({ storeId: b.storeId, action: 'brain.edited', actorUserId: b.userId, summary: 'other store' });

    const first = await auditService.list(a.storeId, { limit: 2 });
    expect(first.items.map((i) => i.summary)).toEqual(['entry 4', 'entry 3']);
    expect(first.nextCursor).toBeTruthy();
    const second = await auditService.list(a.storeId, { limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((i) => i.summary)).toEqual(['entry 2', 'entry 1']);
    const last = await auditService.list(a.storeId, { limit: 2, cursor: second.nextCursor! });
    expect(last.items.map((i) => i.summary)).toEqual(['entry 0']);
    expect(last.nextCursor).toBeNull();

    expect((await auditService.list(a.storeId, { limit: 50, category: 'BRAIN' })).items).toHaveLength(2);
    expect((await auditService.list(a.storeId, { limit: 50, action: 'cost.shipping_source_changed' })).items).toHaveLength(3);
    expect((await auditService.list(a.storeId, { limit: 50, actor: b.userId })).items).toHaveLength(0);
    expect((await auditService.list(b.storeId, { limit: 50 })).items.map((i) => i.summary)).toEqual(['other store']);
    await expect(auditService.list(a.storeId, { limit: 5, cursor: 'not-a-cursor' })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
  });

  it('cannot be edited or deleted, except by the privacy purge', async () => {
    const { storeId, userId } = await makeStore();
    await auditService.record({ storeId, action: 'brain.edited', actorUserId: userId });
    await expect(prisma.auditEntry.updateMany({ where: { storeId }, data: { summary: 'changed' } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditEntry.deleteMany({ where: { storeId } })).rejects.toThrow(/append-only/);
    expect(await prisma.auditEntry.count({ where: { storeId } })).toBe(1);
  });

  it('is erased with the store by the Shopify shop/redact purge, and nobody else’s history goes with it', async () => {
    const gone = await makeStore();
    const kept = await makeStore();
    await auditService.record({ storeId: gone.storeId, action: 'brain.edited', actorUserId: gone.userId });
    await auditService.record({ storeId: kept.storeId, action: 'brain.edited', actorUserId: kept.userId });
    const delivery = await prisma.webhookDelivery.create({ data: { provider: 'SHOPIFY', topic: 'shop/redact', externalDeliveryId: `purge-${randomUUID()}`, status: 'PROCESSING', payload: {} } });
    expect(await new ShopifyPrivacyPurgeRepository().purgeStore(gone.storeId, delivery.id)).toBe(true);
    expect(await prisma.auditEntry.count({ where: { storeId: gone.storeId } })).toBe(0);
    expect(await prisma.auditEntry.count({ where: { storeId: kept.storeId } })).toBe(1);
  });
});

describeDatabase('audit recording from requests (AHM-228)', () => {
  function appFor(storeId: string, userId: string, status = 200) {
    const app = express();
    app.use(express.json());
    app.use('/v1/stores/:storeId', (req, _res, next) => {
      req.context = { storeId, userId };
      next();
    });
    app.use('/v1/stores/:storeId', recordAudit);
    app.use((_req, res) => {
      res.status(status).json({ ok: true });
    });
    return app;
  }
  const settle = async (storeId: string, count: number) => {
    for (let i = 0; i < 50; i += 1) {
      if ((await prisma.auditEntry.count({ where: { storeId } })) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it('writes one entry for every rule in the catalogue when the write succeeds', async () => {
    const { storeId, userId } = await makeStore();
    const app = appFor(storeId, userId);
    for (const rule of ROUTE_RULES) {
      const res = await request(app)[rule.method.toLowerCase() as 'post'](`/v1/stores/${storeId}${samplePath(rule.pattern)}`).send({ role: 'ANALYST', source: 'COURIER', plan: 'PRO', orderId: randomUUID(), accessToken: 'leak' });
      expect(res.status).toBe(200);
    }
    await settle(storeId, ROUTE_RULES.length);
    const rows = await prisma.auditEntry.findMany({ where: { storeId } });
    expect(rows).toHaveLength(ROUTE_RULES.length);
    expect(new Set(rows.map((r) => r.action))).toEqual(new Set(ROUTE_RULES.map((r) => r.action)));
    expect(rows.every((r) => r.actorKind === 'USER' && r.actorUserId === userId && r.actorLabel === 'Olive Owner')).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('leak');
    const shipping = rows.find((r) => r.action === 'cost.shipping_source_changed')!;
    expect(shipping.metadata).toEqual({ source: 'COURIER' });
    expect(shipping.summary).toBe('Set shipping cost to come from the courier’s fees');
  });

  it('writes nothing for a read, a refused write or a failed write', async () => {
    const { storeId, userId } = await makeStore();
    await request(appFor(storeId, userId)).get(`/v1/stores/${storeId}/costs/shipping/setting`);
    await request(appFor(storeId, userId, 403)).put(`/v1/stores/${storeId}/costs/shipping/setting`).send({ source: 'COURIER' });
    await request(appFor(storeId, userId, 500)).put(`/v1/stores/${storeId}/costs/shipping/setting`).send({ source: 'COURIER' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await prisma.auditEntry.count({ where: { storeId } })).toBe(0);
  });

  it('writes a retried request once when the caller sends an Idempotency-Key', async () => {
    const { storeId, userId } = await makeStore();
    const app = appFor(storeId, userId);
    for (let i = 0; i < 2; i += 1) await request(app).post(`/v1/stores/${storeId}/team/seats`).set('idempotency-key', 'abc').send({ keepUserIds: [] });
    await settle(storeId, 1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await prisma.auditEntry.count({ where: { storeId } })).toBe(1);
  });
});
