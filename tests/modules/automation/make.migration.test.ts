import { PGlite } from '@electric-sql/pglite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
it('isolates merchant Make credentials, enforces scenario ownership and revokes on uninstall', async () => {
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
    for (const [i, store] of stores.entries()) {
      await db.query(
        `INSERT INTO "Store"("id","shopifyShopId","name","myshopifyDomain","currencyCode","ianaTimezone","updatedAt") VALUES ($1,$2,'Make merchant',$3,'USD','UTC',now())`,
        [store, `make-${i}`, `make-${i}.myshopify.com`],
      );
      await db.query(
        `INSERT INTO "MakeMetaConnection"("storeId","revision","zone","teamId","apiTokenCiphertext","insightsScenarioId","capiScenarioId","verifiedAt","capiTestedAt","reportingEnabled","capiEnabled") VALUES ($1,$1,'eu1',$2,'encrypted-secret',$3,$4,now(),now(),true,true)`,
        [store, i + 1, 100 + i, 200 + i],
      );
    }
    await expect(
      db.query(`UPDATE "MakeMetaConnection" SET "capiScenarioId"=200 WHERE "storeId"=$1`, [
        stores[1],
      ]),
    ).rejects.toThrow(/unique/);
    const permissions = await db.query<{ relrowsecurity: boolean; allowed: boolean }>(
      `SELECT c.relrowsecurity,has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS allowed FROM pg_class c WHERE c.relname IN ('MakeMetaConnection','MakeMetaFact','MakeMetaBudget')`,
    );
    expect(permissions.rows).toHaveLength(3);
    expect(permissions.rows.every((r) => r.relrowsecurity && !r.allowed)).toBe(true);
    await db.query(
      `INSERT INTO "ShopifyConnection"("id","storeId","accessTokenCiphertext","apiVersion","updatedAt") VALUES ($1,$1,'secret','2026-07',now())`,
      [stores[0]],
    );
    await db.query(`UPDATE "ShopifyConnection" SET "status"='UNINSTALLED' WHERE "storeId"=$1`, [
      stores[0],
    ]);
    const rows = (
      await db.query<{
        storeId: string;
        apiTokenCiphertext: string | null;
        capiEnabled: boolean;
        verifiedAt: Date | null;
      }>(
        `SELECT "storeId","apiTokenCiphertext","capiEnabled","verifiedAt" FROM "MakeMetaConnection" ORDER BY "storeId"`,
      )
    ).rows;
    expect(rows[0]).toMatchObject({
      apiTokenCiphertext: null,
      capiEnabled: false,
      verifiedAt: null,
    });
    expect(rows[1]).toMatchObject({ apiTokenCiphertext: 'encrypted-secret', capiEnabled: true });
    await db.query(`DELETE FROM "ShopifyConnection" WHERE "storeId"=$1`, [stores[0]]);
    await db.query(`DELETE FROM "Store" WHERE "id"=$1`, [stores[0]]);
    expect((await db.query('SELECT * FROM "MakeMetaConnection"')).rows).toHaveLength(1);
  } finally {
    await db.close();
  }
}, 60_000);
