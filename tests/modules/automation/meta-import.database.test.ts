import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import {
  MetaImportService,
  importTokenHash,
} from '../../../src/modules/automation/meta-import.service.js';
import { metaDailySchema } from '../../../src/modules/automation/meta-import.schema.js';
const billing = vi.hoisted(() => ({
  requireActive: vi.fn().mockResolvedValue({ accessActive: true }),
}));
vi.mock('../../../src/modules/billing/billing.service.js', () => ({ billingService: billing }));
const db = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const stores: string[] = [];
const service = new MetaImportService();
async function fixture() {
  const id = randomUUID();
  const store = await prisma.store.create({
    data: {
      shopifyShopId: id,
      myshopifyDomain: id + '.myshopify.com',
      name: 'Import test',
      currencyCode: 'USD',
      ianaTimezone: 'UTC',
      shopifyConnection: {
        create: { accessTokenCiphertext: 'test-not-a-token', apiVersion: '2026-07' },
      },
    },
  });
  stores.push(store.id);
  return { storeId: store.id, ...(await service.rotate(store.id)) };
}
function row(spend = '12.50', observed = new Date()) {
  return metaDailySchema.parse({
    version: 1,
    level: 'account',
    account_id: 'act_123456',
    account_name: 'Imported account',
    account_currency: 'EGP',
    date_start: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
    date_stop: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
    spend,
    impressions: '1000',
    clicks: '12',
    observed_at: observed.toISOString(),
  });
}
afterEach(async () => {
  if (!stores.length) return;
  await prisma.shopifyConnection.deleteMany({ where: { storeId: { in: stores } } });
  await prisma.store.deleteMany({ where: { id: { in: stores.splice(0) } } });
  billing.requireActive.mockReset().mockResolvedValue({ accessActive: true });
});
db('store-scoped external reports in PostgreSQL', () => {
  it('stores only a hash, supports a report-free check and never returns a key/hash on reads', async () => {
    const f = await fixture();
    expect(
      (await prisma.automationMetaConnection.findUniqueOrThrow({ where: { storeId: f.storeId } }))
        .tokenHash,
    ).toBe(importTokenHash(f.token));
    expect(await service.receive(f.token)).toMatchObject({
      kind: 'connection_check',
      savedRows: 0,
    });
    const status = await service.status(f.storeId);
    expect(status.totalRows).toBe(0);
    expect(status.lastCheckedAt).not.toBeNull();
    expect(JSON.stringify(status)).not.toContain(f.token);
    expect(JSON.stringify(status)).not.toContain(importTokenHash(f.token));
  });
  it('does not double count retries, replaces later snapshots and rejects older deliveries', async () => {
    const f = await fixture();
    const earlier = row('12.50', new Date(Date.now() - 60_000));
    expect((await service.receive(f.token, earlier)).savedRows).toBe(1);
    expect((await service.receive(f.token, earlier)).savedRows).toBe(0);
    expect((await service.receive(f.token, row('13.75'))).savedRows).toBe(1);
    expect((await service.receive(f.token, earlier)).savedRows).toBe(0);
    const status = await service.status(f.storeId);
    expect(status.totalRows).toBe(1);
    expect(status.rows[0]?.spend).toBe('13.75');
    expect(status.rows[0]?.currency).toBe('EGP'); // Never assume the Shopify store currency.
  });
  it('serializes concurrent snapshots and never lets an older report overwrite a newer one', async () => {
    const f = await fixture();
    const now = Date.now();
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        service.receive(f.token, row(String(i), new Date(now - (5 - i) * 1_000))),
      ),
    );
    expect((await service.status(f.storeId)).rows[0]?.spend).toBe('5');
  });
  it('isolates stores and rejects currency changes without corrupting the original snapshot', async () => {
    const one = await fixture(),
      two = await fixture();
    await service.receive(one.token, row());
    expect((await service.status(two.storeId)).totalRows).toBe(0);
    await expect(
      service.receive(one.token, { ...row(), account_currency: 'USD' }),
    ).rejects.toMatchObject({ code: 'IMPORT_CURRENCY_CONFLICT' });
    expect((await service.status(one.storeId)).rows[0]?.currency).toBe('EGP');
  });
  it('immediately rejects rotated/revoked keys and disables keys on Shopify disconnect', async () => {
    const f = await fixture();
    const next = await service.rotate(f.storeId);
    await expect(service.receive(f.token)).rejects.toMatchObject({ statusCode: 401 });
    await service.revoke(f.storeId);
    await expect(service.receive(next.token)).rejects.toMatchObject({ statusCode: 401 });
    const third = await service.rotate(f.storeId);
    await prisma.shopifyConnection.update({
      where: { storeId: f.storeId },
      data: { status: 'DISCONNECTED' },
    });
    expect((await service.status(f.storeId)).enabled).toBe(false);
    await expect(service.receive(third.token)).rejects.toMatchObject({ statusCode: 401 });
  });
  it('stops imports when billing access fails; clearing reports revokes the key too', async () => {
    const f = await fixture();
    billing.requireActive.mockRejectedValueOnce(new Error('Subscription inactive'));
    await expect(service.receive(f.token, row())).rejects.toThrow('Subscription inactive');
    expect((await service.status(f.storeId)).totalRows).toBe(0);
    await service.receive(f.token, row());
    await service.clearReports(f.storeId);
    expect(await service.status(f.storeId)).toMatchObject({
      enabled: false,
      totalRows: 0,
      lastReceivedAt: null,
    });
    await expect(service.receive(f.token)).rejects.toMatchObject({ statusCode: 401 });
  });
});
