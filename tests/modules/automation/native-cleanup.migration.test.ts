import { PGlite } from '@electric-sql/pglite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('removes retired transports and their uninstall triggers while keeping native conversions paused', async () => {
  const db = new PGlite();
  try {
    const root = join(process.cwd(), 'prisma/migrations');
    const cleanup = '20261021100000_native_channels_cleanup';
    for (const name of readdirSync(root).sort()) {
      const file = join(root, name, 'migration.sql');
      if (name < cleanup && existsSync(file))
        await db.exec(readFileSync(file, 'utf8').replaceAll('INDEX CONCURRENTLY', 'INDEX'));
    }
    await db.exec(`INSERT INTO "Store"("id","shopifyShopId","name","myshopifyDomain","currencyCode","ianaTimezone","updatedAt") VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','cleanup','Test','cleanup.myshopify.com','EGP','UTC',now());
      INSERT INTO "ConversionDestination"("id","storeId","provider","externalId","status","configJson","updatedAt") VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','META','native','DISABLED','{"authSource":"META_CONNECTION","deliveryMode":"PAUSED"}',now());`);
    await db.exec(readFileSync(join(root, cleanup, 'migration.sql'), 'utf8'));
    const removed = await db.query(
      `SELECT to_regclass('public."MakeMetaConnection"') AS legacy, to_regclass('public."WindsorMetaConnection"') AS authorization, to_regclass('public.windsor_meta_ads') AS exports`,
    );
    expect(removed.rows).toEqual([{ legacy: null, authorization: null, exports: null }]);
    expect(
      (await db.query('SELECT "status","configJson" FROM "ConversionDestination"')).rows,
    ).toEqual([
      { status: 'DISABLED', configJson: { authSource: 'META_CONNECTION', deliveryMode: 'PAUSED' } },
    ]);
    expect(
      (
        await db.query(
          `SELECT tgname FROM pg_trigger WHERE tgname IN ('make_meta_disconnect','automation_meta_disconnect','windsor_meta_disconnect')`,
        )
      ).rows,
    ).toEqual([]);
    // Cascading tenant cleanup must not invoke functions referring to deleted tables.
    await db.exec(`DELETE FROM "Store" WHERE id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`);
  } finally {
    await db.close();
  }
}, 60_000);
