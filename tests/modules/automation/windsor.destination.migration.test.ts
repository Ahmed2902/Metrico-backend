import { PGlite } from '@electric-sql/pglite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('accepts flat Windsor rows, replaces by account/date/ad, stamps delivery time and blocks public access', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;');
    const root = join(process.cwd(), 'prisma/migrations');
    for (const name of readdirSync(root).sort()) {
      const path = join(root, name, 'migration.sql');
      if (existsSync(path))
        await db.exec(readFileSync(path, 'utf8').replaceAll('INDEX CONCURRENTLY', 'INDEX'));
    }
    await db.exec(`INSERT INTO windsor_meta_ads(account_id,date,ad_id,account_currency,spend,received_at)
      VALUES ('act_111','2026-10-19','44','EGP',12.300000001,'2000-01-01'),('222','2026-10-19','44','EGP',99,'2000-01-01');`);
    await db.exec(`INSERT INTO windsor_meta_ads(account_id,date,ad_id,account_currency,spend)
      VALUES ('act_111','2026-10-19','44','EGP',15)
      ON CONFLICT(account_id,date,ad_id) DO UPDATE SET spend=EXCLUDED.spend;`);
    const { rows } = await db.query<{
      account_id: string;
      spend: string;
      fresh: boolean;
      purchases: string | null;
    }>(
      `SELECT account_id,spend::text,received_at>'2000-01-01'::timestamptz AS fresh,actions_offsite_conversion_fb_pixel_purchase::text AS purchases FROM windsor_meta_ads ORDER BY account_id`,
    );
    expect(rows).toEqual([
      { account_id: '222', spend: '99.000000000', fresh: true, purchases: null },
      { account_id: 'act_111', spend: '15.000000000', fresh: true, purchases: null },
    ]);
    await expect(
      db.exec(
        `INSERT INTO windsor_meta_ads(account_id,date,ad_id,account_currency,spend) VALUES ('111','2026-10-20','55','EGP',-1)`,
      ),
    ).rejects.toThrow(/check/);
    await expect(
      db.exec(
        `INSERT INTO windsor_meta_ads(account_id,date,ad_id,account_currency) VALUES ('invalid','2026-10-20','55','EGP')`,
      ),
    ).rejects.toThrow(/check/);
    const permissions = await db.query<{ secure: boolean; exposed: boolean }>(
      `SELECT c.relrowsecurity AS secure, has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS exposed FROM pg_class c WHERE c.relname='windsor_meta_ads'`,
    );
    expect(permissions.rows).toEqual([{ secure: true, exposed: false }]);
    await db.exec('SET ROLE anon');
    await expect(db.query('SELECT * FROM windsor_meta_ads')).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
  } finally {
    await db.close();
  }
}, 60000);
