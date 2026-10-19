import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('commerce evaluation migration', () => {
  it('applies against the complete existing schema, invalidates facts and respects tenant/privacy boundaries', async () => {
    const db = new PGlite();
    try {
      await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
      const root = join(process.cwd(), 'prisma/migrations');
      for (const dir of readdirSync(root).sort()) {
        const file = join(root, dir, 'migration.sql');
        if (!existsSync(file)) continue;
        const sql = readFileSync(file, 'utf8');
        // Embedded PostgreSQL runs an exec batch in a transaction. Existing concurrent indexes
        // are created normally in this isolated fixture; the new commerce migration is unchanged.
        await db.exec(
          dir === '20261018120000_commerce_intelligence'
            ? sql
            : sql.replaceAll('INDEX CONCURRENTLY', 'INDEX'),
        );
      }
      const permissions = await db.query<{ relrowsecurity: boolean; readable: boolean }>(
        `SELECT c.relrowsecurity, has_table_privilege('anon', c.oid, 'SELECT') AS readable FROM pg_class c WHERE c.relname IN ('CommerceEvaluation','CommerceBrief')`,
      );
      expect(permissions.rows).toHaveLength(2);
      expect(permissions.rows.every((p) => p.relrowsecurity && !p.readable)).toBe(true);
      const store = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      for (const [id, name] of [
        [store, 'one'],
        [other, 'two'],
      ])
        await db.query(
          'INSERT INTO "Store"("id","shopifyShopId","name","myshopifyDomain","currencyCode","ianaTimezone","updatedAt") VALUES ($1,$2,$2,$3,\'EGP\',\'Africa/Cairo\',now())',
          [id, name, `${name}.myshopify.com`],
        );
      await db.query(
        'INSERT INTO "CommerceEvaluation"("storeId","days","snapshot","nextRefreshAt") VALUES ($1,7,\'{"valid":true}\',now()+interval \'1 day\'),($2,7,\'{"valid":true}\',now()+interval \'1 day\')',
        [store, other],
      );
      const order = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      await db.query(
        'INSERT INTO "Order"("id","storeId","shopifyOrderId","name","shopifyCreatedAt","currencyCode","updatedAt") VALUES ($1,$2,\'123\',\'#123\',now(),\'EGP\',now())',
        [order, store],
      );
      const rows = await db.query<{ storeId: string; generation: number; snapshot: unknown }>(
        'SELECT "storeId","generation","snapshot" FROM "CommerceEvaluation" ORDER BY "storeId"',
      );
      expect(rows.rows[0]).toMatchObject({ storeId: store, generation: 1, snapshot: null });
      expect(rows.rows[1]).toMatchObject({
        storeId: other,
        generation: 0,
        snapshot: { valid: true },
      });
      // Product status and inventory tracking affect availability findings.
      // Their source updates must invalidate the same tenant's cached evaluation.
      const product = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      const variant = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
      const item = '11111111-1111-4111-8111-111111111111';
      await db.query(
        `INSERT INTO "Product"("id","storeId","shopifyProductId","title","status","updatedAt")
         VALUES ($1,$2,'product-1','A shirt','ACTIVE',now())`,
        [product, store],
      );
      await db.query(
        `UPDATE "CommerceEvaluation" SET "snapshot"='{"valid":true}',"nextRefreshAt"=now()+interval '1 day' WHERE "storeId"=$1`,
        [store],
      );
      await db.query('UPDATE "Product" SET "status"=$2 WHERE "id"=$1', [
        product,
        'DRAFT',
      ]);
      const productInvalidated = await db.query<{ snapshot: unknown }>(
        'SELECT "snapshot" FROM "CommerceEvaluation" WHERE "storeId"=$1 AND "days"=7',
        [store],
      );
      expect(productInvalidated.rows[0]?.snapshot).toBeNull();

      await db.query(
        `INSERT INTO "ProductVariant"("id","storeId","productId","shopifyVariantId","title","updatedAt")
         VALUES ($1,$2,$3,'variant-1','Standard',now())`,
        [variant, store, product],
      );
      await db.query(
        `INSERT INTO "InventoryItem"("id","storeId","variantId","shopifyInventoryItemId","updatedAt")
         VALUES ($1,$2,$3,'item-1',now())`,
        [item, store, variant],
      );
      await db.query(
        `UPDATE "CommerceEvaluation" SET "snapshot"='{"valid":true}',"nextRefreshAt"=now()+interval '1 day' WHERE "storeId"=$1`,
        [store],
      );
      await db.query('UPDATE "InventoryItem" SET "tracked"=true WHERE "id"=$1', [
        item,
      ]);
      const inventoryInvalidated = await db.query<{ snapshot: unknown }>(
        'SELECT "snapshot" FROM "CommerceEvaluation" WHERE "storeId"=$1 AND "days"=7',
        [store],
      );
      expect(inventoryInvalidated.rows[0]?.snapshot).toBeNull();

      const location = '22222222-2222-4222-8222-222222222222';
      await db.query(
        `INSERT INTO "Location"("id","storeId","shopifyLocationId","name","updatedAt")
         VALUES ($1,$2,'location-1','Storefront',now())`,
        [location, store],
      );
      await db.query(
        `UPDATE "CommerceEvaluation" SET "snapshot"='{"valid":true}',"nextRefreshAt"=now()+interval '1 day' WHERE "storeId"=$1`,
        [store],
      );
      await db.query('UPDATE "Location" SET "fulfillsOnlineOrders"=false WHERE "id"=$1', [
        location,
      ]);
      expect(
        (
          await db.query<{ snapshot: unknown }>(
            'SELECT "snapshot" FROM "CommerceEvaluation" WHERE "storeId"=$1 AND "days"=7',
            [store],
          )
        ).rows[0]?.snapshot,
      ).toBeNull();

      await db.query(
        `UPDATE "CommerceEvaluation" SET "snapshot"='{"valid":true}',"nextRefreshAt"=now()+interval '1 day' WHERE "storeId"=$1`,
        [store],
      );
      await db.query('UPDATE "Store" SET "ianaTimezone"=$2 WHERE "id"=$1', [
        store,
        'UTC',
      ]);
      expect(
        (
          await db.query<{ snapshot: unknown }>(
            'SELECT "snapshot" FROM "CommerceEvaluation" WHERE "storeId"=$1 AND "days"=7',
            [store],
          )
        ).rows[0]?.snapshot,
      ).toBeNull();
      const otherUnaffected = await db.query<{ snapshot: unknown }>(
        'SELECT "snapshot" FROM "CommerceEvaluation" WHERE "storeId"=$1 AND "days"=7',
        [other],
      );
      expect(otherUnaffected.rows[0]?.snapshot).toEqual({ valid: true });
      await db.query(
        'INSERT INTO "CommerceBrief"("id","storeId","week","snapshot") VALUES ($1,$2,\'2026-10-05\',\'{}\')',
        ['dddddddd-dddd-4ddd-8ddd-dddddddddddd', store],
      );
      await db.query('DELETE FROM "Order" WHERE "id"=$1', [order]);
      expect(
        (await db.query('SELECT * FROM "CommerceBrief" WHERE "storeId"=$1', [store])).rows,
      ).toHaveLength(0);
      expect(
        (await db.query("SELECT tgname FROM pg_trigger WHERE tgname LIKE 'commerce_%'")).rows,
      ).toHaveLength(12);
    } finally {
      await db.close();
    }
  }, 60_000);
});
