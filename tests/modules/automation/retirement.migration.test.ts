import { PGlite } from '@electric-sql/pglite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('pauses existing destinations and queues, revokes retired credentials and preserves report history', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
    const root = join(process.cwd(), 'prisma/migrations');
    const retirement = '20261020110000_retire_automation_delivery';
    for (const name of readdirSync(root).sort()) {
      const path = join(root, name, 'migration.sql');
      if (name !== retirement && existsSync(path))
        await db.exec(readFileSync(path, 'utf8').replaceAll('INDEX CONCURRENTLY', 'INDEX'));
    }
    await db.exec(`
      INSERT INTO "Store"("id","shopifyShopId","name","myshopifyDomain","currencyCode","ianaTimezone","updatedAt")
      VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','retirement','Test','retirement.myshopify.com','EGP','UTC',now());
      INSERT INTO "ConversionDestination"("id","storeId","provider","externalId","status","configJson","updatedAt")
      VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','META','pixel','ACTIVE','{"deliveryMode":"LIVE","adAccountId":"111"}',now()),
             ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','META','legacy-null','ACTIVE','null'::jsonb,now());
      INSERT INTO "ConversionDelivery"("id","storeId","destinationId","provider","eventKey","eventName","eventAt","status","updatedAt")
      VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','META','pending','PURCHASE',now(),'RETRY',now()),
             ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','META','history','PURCHASE',now(),'DELIVERED',now());
      INSERT INTO "MakeMetaConnection"("storeId","revision","zone","teamId","apiTokenCiphertext","reportingEnabled","capiEnabled","funnelEvents")
      VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',gen_random_uuid(),'eu1',1,'encrypted',true,true,true);
      INSERT INTO "MakeMetaFact"("storeId","accountId","level","entityId","reportDate","currency","metrics","observedAt")
      VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','111','account','111','2026-10-19','EGP','{"spend":"12.30"}',now());
    `);
    const migration = readFileSync(join(root, retirement, 'migration.sql'), 'utf8');
    await db.exec(migration);
    await db.exec(migration); // Safe to replay; historical outcomes remain unchanged.
    expect(
      (
        await db.query(
          `SELECT "status", "configJson" FROM "ConversionDestination" WHERE "externalId"='pixel'`,
        )
      ).rows,
    ).toEqual([{ status: 'DISABLED', configJson: { deliveryMode: 'PAUSED', adAccountId: '111' } }]);
    expect(
      (
        await db.query(
          'SELECT "eventKey", "status", "reasonCode" FROM "ConversionDelivery" ORDER BY "eventKey"',
        )
      ).rows,
    ).toEqual([
      { eventKey: 'history', status: 'DELIVERED', reasonCode: null },
      { eventKey: 'pending', status: 'SKIPPED', reasonCode: 'CAPI_DISABLED' },
    ]);
    expect(
      (
        await db.query(
          'SELECT "apiTokenCiphertext", "reportingEnabled", "capiEnabled", "funnelEvents" FROM "MakeMetaConnection"',
        )
      ).rows,
    ).toEqual([
      {
        apiTokenCiphertext: null,
        reportingEnabled: false,
        capiEnabled: false,
        funnelEvents: false,
      },
    ]);
    expect(
      (
        await db.query(
          `SELECT "configJson" FROM "ConversionDestination" WHERE "externalId"='legacy-null'`,
        )
      ).rows,
    ).toEqual([{ configJson: { deliveryMode: 'PAUSED' } }]);
    expect((await db.query('SELECT "metrics" FROM "MakeMetaFact"')).rows).toEqual([
      { metrics: { spend: '12.30' } },
    ]);
  } finally {
    await db.close();
  }
}, 60000);
