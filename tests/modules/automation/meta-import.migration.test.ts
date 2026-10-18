import { PGlite } from '@electric-sql/pglite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('protects import tables, revokes keys on disconnect and cascades store deletion', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
    const root = join(process.cwd(), 'prisma/migrations');
    for (const name of readdirSync(root).sort()) {
      const path = join(root, name, 'migration.sql');
      if (existsSync(path))
        await db.exec(readFileSync(path, 'utf8').replaceAll('INDEX CONCURRENTLY', 'INDEX'));
    }
    const permissions = await db.query<{
      relrowsecurity: boolean;
      allowed: boolean;
    }>(`SELECT c.relrowsecurity,
      has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS allowed
      FROM pg_class c WHERE c.relname IN ('AutomationMetaConnection','AutomationMetaDaily')`);
    expect(permissions.rows).toHaveLength(2);
    expect(permissions.rows.every((r) => r.relrowsecurity && !r.allowed)).toBe(true);
    const store = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    await db.query(
      `INSERT INTO "Store"("id","shopifyShopId","name","myshopifyDomain","currencyCode","ianaTimezone","updatedAt") VALUES ($1,'make-test','Test','make-test.myshopify.com','USD','UTC',now())`,
      [store],
    );
    await db.query(
      `INSERT INTO "ShopifyConnection"("id","storeId","accessTokenCiphertext","apiVersion","updatedAt") VALUES ('ffffffff-ffff-4fff-8fff-ffffffffffff',$1,'test','2026-07',now())`,
      [store],
    );
    await db.query(
      `INSERT INTO "AutomationMetaConnection"("storeId","tokenHash","tokenHint") VALUES ($1,$2,'aaaaaa')`,
      [store, 'a'.repeat(64)],
    );
    await db.query(
      `INSERT INTO "AutomationMetaDaily"("storeId","accountId","reportDate","accountName","currency","spend","impressions","clicks","observedAt") VALUES ($1,'123',CURRENT_DATE,'Account','USD',1,2,0,now())`,
      [store],
    );
    await db.query(`UPDATE "ShopifyConnection" SET "status"='UNINSTALLED' WHERE "storeId"=$1`, [
      store,
    ]);
    expect(
      (
        await db.query<{ tokenHash: string | null }>(
          `SELECT "tokenHash" FROM "AutomationMetaConnection" WHERE "storeId"=$1`,
          [store],
        )
      ).rows[0]?.tokenHash,
    ).toBeNull();
    await db.exec('SET ROLE anon');
    await expect(db.query('SELECT * FROM "AutomationMetaConnection"')).rejects.toThrow(
      /permission denied/,
    );
    await db.exec('RESET ROLE');
    await db.exec('SET ROLE authenticated');
    await expect(db.query('SELECT * FROM "AutomationMetaDaily"')).rejects.toThrow(
      /permission denied/,
    );
    await db.exec('RESET ROLE');
    await db.query('DELETE FROM "ShopifyConnection" WHERE "storeId"=$1', [store]);
    await db.query('DELETE FROM "Store" WHERE "id"=$1', [store]);
    expect((await db.query('SELECT * FROM "AutomationMetaDaily"')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM "AutomationMetaConnection"')).rows).toHaveLength(0);
    expect(
      (await db.query(`SELECT to_regclass('"MetaConnection"') AS original`)).rows[0]?.original,
    ).not.toBeNull();
  } finally {
    await db.close();
  }
}, 60_000);
