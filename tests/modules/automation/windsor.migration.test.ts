import { PGlite } from '@electric-sql/pglite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('applies Windsor migration, isolates authorization sessions, blocks public access and revokes on uninstall', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
    const root = join(process.cwd(), 'prisma/migrations');
    for (const name of readdirSync(root).sort()) {
      const path = join(root, name, 'migration.sql');
      if (existsSync(path))
        await db.exec(readFileSync(path, 'utf8').replaceAll('INDEX CONCURRENTLY', 'INDEX'));
    }
    const stores = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
    for (const [i, id] of stores.entries()) {
      await db.query(
        `INSERT INTO "Store"("id","shopifyShopId","name","myshopifyDomain","currencyCode","ianaTimezone","updatedAt") VALUES ($1,$2,'Windsor',$3,'EGP','UTC',now())`,
        [id, `windsor-${i}`, `windsor-${i}.myshopify.com`],
      );
      await db.query(
        `INSERT INTO "WindsorMetaConnection"("storeId","revision","authorizationTokenCiphertext","authorizationTokenHash","authorizedAt","accountId","reportingEnabled") VALUES ($1,$1,'encrypted',$2,now(),'111',true)`,
        [id, `hash-${i}`],
      );
    }
    await expect(
      db.query(
        `UPDATE "WindsorMetaConnection" SET "authorizationTokenHash"='hash-0' WHERE "storeId"=$1`,
        [stores[1]],
      ),
    ).rejects.toThrow(/unique/);
    const permissions = await db.query<{ relrowsecurity: boolean; allowed: boolean }>(
      `SELECT c.relrowsecurity,has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS allowed FROM pg_class c WHERE c.relname IN ('WindsorMetaConnection','WindsorMetaFact')`,
    );
    expect(permissions.rows).toHaveLength(2);
    expect(permissions.rows.every((r) => r.relrowsecurity && !r.allowed)).toBe(true);
    await db.query(
      `INSERT INTO "ShopifyConnection"("id","storeId","accessTokenCiphertext","apiVersion","updatedAt") VALUES ($1,$1,'secret','2026-07',now())`,
      [stores[0]],
    );
    await db.query(`UPDATE "ShopifyConnection" SET "status"='UNINSTALLED' WHERE "storeId"=$1`, [
      stores[0],
    ]);
    const rows = (
      await db.query(
        `SELECT "authorizationTokenCiphertext","authorizedAt","reportingEnabled" FROM "WindsorMetaConnection" ORDER BY "storeId"`,
      )
    ).rows;
    expect(rows[0]).toMatchObject({
      authorizationTokenCiphertext: null,
      authorizedAt: null,
      reportingEnabled: false,
    });
    expect(rows[1]).toMatchObject({
      authorizationTokenCiphertext: 'encrypted',
      reportingEnabled: true,
    });
    await db.query(`DELETE FROM "ShopifyConnection" WHERE "storeId"=$1`, [stores[0]]);
    await db.query(`DELETE FROM "Store" WHERE "id"=$1`, [stores[0]]);
    expect((await db.query('SELECT * FROM "WindsorMetaConnection"')).rows).toHaveLength(1);
  } finally {
    await db.close();
  }
}, 60000);
