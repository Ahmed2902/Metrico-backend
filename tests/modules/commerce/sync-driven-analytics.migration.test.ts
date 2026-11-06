import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { bulkReplaceInventoryLevels } from '../../../src/modules/shopify/shared/shopify-bulk-write.js';
import { appendInventorySnapshots } from '../../../src/modules/shopify/shared/shopify-inventory-write.js';

const store = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const product = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const variant = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const item = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const location = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const db = new PGlite();
const sqlClient = {
  $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const sql = parts.reduce(
      (out, part, index) => out + part + (index < values.length ? `$${index + 1}` : ''),
      '',
    );
    return (await db.query(sql, values)).affectedRows ?? 0;
  },
} as never;
async function revision() {
  return (
    (
      await db.query<{ revision: number }>(
        'SELECT revision::int FROM "StoreDataRevision" WHERE "storeId"=$1',
        [store],
      )
    ).rows[0]?.revision ?? 0
  );
}

describe('sync-driven analytics database contract', () => {
  beforeAll(async () => {
    await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
    for (const dir of readdirSync('prisma/migrations').sort()) {
      const path = `prisma/migrations/${dir}/migration.sql`;
      if (existsSync(path))
        await db.exec(readFileSync(path, 'utf8').replaceAll('INDEX CONCURRENTLY', 'INDEX'));
    }
    for (const [id, name] of [
      [store, 'one'],
      [other, 'two'],
    ])
      await db.query(
        `INSERT INTO "Store"(id,"shopifyShopId",name,"myshopifyDomain","currencyCode","ianaTimezone","updatedAt") VALUES ($1,$2,$2,$3,'USD','Africa/Cairo',now())`,
        [id, name, `${name}.myshopify.com`],
      );
    await db.query(
      `INSERT INTO "Product"(id,"storeId","shopifyProductId",title,status,"updatedAt") VALUES ($1,$2,'p','Shirt','ACTIVE',now())`,
      [product, store],
    );
    await db.query(
      `INSERT INTO "ProductVariant"(id,"storeId","productId","shopifyVariantId",title,"updatedAt") VALUES ($1,$2,$3,'v','M',now())`,
      [variant, store, product],
    );
    await db.query(
      `INSERT INTO "InventoryItem"(id,"storeId","variantId","shopifyInventoryItemId","updatedAt") VALUES ($1,$2,$3,'i',now())`,
      [item, store, variant],
    );
    await db.query(
      `INSERT INTO "Location"(id,"storeId","shopifyLocationId",name,"isActive","fulfillsOnlineOrders","updatedAt") VALUES ($1,$2,'l','Main',true,true,now())`,
      [location, store],
    );
  }, 30_000);
  afterAll(async () => {
    await db.close();
  });

  it('keeps unchanged syncs cached and invalidates only the changed tenant', async () => {
    await db.query(
      `INSERT INTO "CommerceEvaluation"("storeId",days,snapshot) VALUES ($1,7,'{"valid":true}'),($2,7,'{"valid":true}')`,
      [store, other],
    );
    await db.query(
      `INSERT INTO "AnalyticsReadCache"("storeId",namespace,"keyHash",revision,payload) VALUES ($1,'test','key',0,'{}'),($2,'test','key',0,'{}')`,
      [store, other],
    );
    const before = await revision();
    await db.query(
      `UPDATE "Product" SET "updatedAt"=now(), "shopifyUpdatedAt"=now(), "rawJson"='{"ignored":"provider metadata"}' WHERE id=$1`,
      [product],
    );
    expect(await revision()).toBe(before);
    expect((await db.query('SELECT * FROM "AnalyticsReadCache"')).rows).toHaveLength(2);
    await db.query('UPDATE "Product" SET title=\'Changed shirt\' WHERE id=$1', [product]);
    expect(await revision()).toBe(before + 1);
    expect((await db.query('SELECT "storeId" FROM "AnalyticsReadCache"')).rows).toEqual([
      { storeId: other },
    ]);
    expect(
      (await db.query('SELECT snapshot FROM "CommerceEvaluation" WHERE "storeId"=$1', [other]))
        .rows,
    ).toEqual([{ snapshot: { valid: true } }]);
  });

  it('preserves inventory identity, skips duplicate snapshots and invalidates only changed quantities', async () => {
    const now = new Date();
    const row = {
      inventoryItemId: item,
      locationId: location,
      available: 8,
      incoming: 0,
      committed: 0,
      onHand: 8,
      reserved: 0,
      damaged: 0,
      safetyStock: 0,
      qualityControl: 0,
      sourceUpdatedAt: now,
    };
    await bulkReplaceInventoryLevels(sqlClient, [row], now);
    await appendInventorySnapshots(sqlClient, [{ ...row, observedAt: now }], 'INITIAL_SYNC');
    const before = await revision();
    const id = (await db.query('SELECT id FROM "InventoryLevelCurrent"')).rows[0];
    await bulkReplaceInventoryLevels(sqlClient, [row], new Date(now.getTime() + 1000));
    await appendInventorySnapshots(
      sqlClient,
      [{ ...row, observedAt: now }],
      'MANUAL_RECONCILIATION',
    );
    expect(await revision()).toBe(before);
    expect((await db.query('SELECT id FROM "InventoryLevelCurrent"')).rows[0]).toEqual(id);
    expect((await db.query('SELECT * FROM "InventorySnapshot"')).rows).toHaveLength(1);
    await bulkReplaceInventoryLevels(sqlClient, [{ ...row, available: 5 }], now);
    await appendInventorySnapshots(
      sqlClient,
      [{ ...row, available: 5, observedAt: now }],
      'WEBHOOK_RECONCILIATION',
    );
    expect(await revision()).toBe(before + 1);
    expect((await db.query('SELECT * FROM "InventorySnapshot"')).rows).toHaveLength(2);
  });

  it('persists only the earliest work deadline and schedules webhook delivery without polling', async () => {
    await db.exec('DELETE FROM "WorkerSignal"');
    await db.query(`SELECT metrico_schedule_work('test', now()+interval '2 hours')`);
    await db.query(`SELECT metrico_schedule_work('test', now()+interval '4 hours')`);
    await db.query(`SELECT metrico_schedule_work('test', now()+interval '1 hour')`);
    expect((await db.query(`SELECT name FROM "WorkerSignal"`)).rows).toEqual([{ name: 'test' }]);
    await db.query(
      `INSERT INTO "WebhookDelivery"(id,provider,"externalDeliveryId",topic,payload,"updatedAt","nextAttemptAt",status) VALUES (gen_random_uuid(),'SHOPIFY','test','products/update','{}',now(),now(),'QUEUED')`,
    );
    expect(
      (await db.query(`SELECT name FROM "WorkerSignal" WHERE name='shopifyWebhook'`)).rows,
    ).toHaveLength(1);
    const permissions = await db.query<{ relrowsecurity: boolean; readable: boolean }>(
      `SELECT relrowsecurity, has_table_privilege('anon',oid,'SELECT') AS readable FROM pg_class WHERE relname IN ('AnalyticsReadCache','StoreDataRevision','WorkerSignal')`,
    );
    expect(permissions.rows.every((r) => r.relrowsecurity && !r.readable)).toBe(true);
  });
});
