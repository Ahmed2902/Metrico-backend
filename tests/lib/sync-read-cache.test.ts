import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const sql = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn() }));
vi.mock('../../src/lib/prisma.js', () => ({
  prisma: { $queryRaw: sql.query, $executeRaw: sql.execute },
}));
vi.mock('../../src/lib/data-mode.js', () => ({ isDemoData: () => false }));
import { SyncReadCache } from '../../src/lib/sync-read-cache.js';
const db = new PGlite();
const store = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
async function query(parts: TemplateStringsArray, ...values: unknown[]) {
  const statement = parts.reduce(
    (text, part, i) => text + part + (i < values.length ? `$${i + 1}` : ''),
    '',
  );
  return db.query(statement, values);
}
beforeAll(async () => {
  await db.exec(
    `CREATE TABLE "Store"(id uuid PRIMARY KEY); CREATE TABLE "StoreDataRevision"("storeId" uuid PRIMARY KEY, revision bigint); CREATE TABLE "AnalyticsReadCache"("storeId" uuid, namespace text, "keyHash" text, revision bigint, payload jsonb, PRIMARY KEY("storeId",namespace,"keyHash"));`,
  );
  await db.query('INSERT INTO "Store" VALUES ($1)', [store]);
  sql.query.mockImplementation(
    async (...args: [TemplateStringsArray, ...unknown[]]) => (await query(...args)).rows,
  );
  sql.execute.mockImplementation(
    async (...args: [TemplateStringsArray, ...unknown[]]) => (await query(...args)).affectedRows,
  );
}, 30_000);
afterAll(async () => {
  await db.close();
});
describe('persistent source-generation cache', () => {
  it('reuses results after process restart and explicit fresh requests until actual data changes', async () => {
    const loader = vi.fn().mockResolvedValue({ revenue: 25 });
    const options = { versionScope: store };
    await new SyncReadCache('report').run('same-range', loader, options);
    await new SyncReadCache('report').run('same-range', loader, { ...options, fresh: true });
    expect(loader).toHaveBeenCalledTimes(1);
    await db.query('INSERT INTO "StoreDataRevision" VALUES ($1,1)', [store]);
    loader.mockResolvedValue({ revenue: 50 });
    expect(await new SyncReadCache('report').run('same-range', loader, options)).toEqual({
      revenue: 50,
    });
    expect(loader).toHaveBeenCalledTimes(2);
  });
  it('coalesces requests and never publishes a stale result across a concurrent source change', async () => {
    let finish!: (value: { revenue: number }) => void;
    const loader = vi.fn(
      () =>
        new Promise<{ revenue: number }>((resolve) => {
          finish = resolve;
        }),
    );
    const cache = new SyncReadCache('raced-report');
    const a = cache.run('range', loader, { versionScope: store });
    const b = cache.run('range', loader, { versionScope: store });
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    await db.query('UPDATE "StoreDataRevision" SET revision=2 WHERE "storeId"=$1', [store]);
    finish({ revenue: 10 });
    await Promise.all([a, b]);
    expect(
      (await db.query(`SELECT * FROM "AnalyticsReadCache" WHERE namespace='raced-report'`)).rows,
    ).toHaveLength(0);
    const latest = vi.fn().mockResolvedValue({ revenue: 99 });
    expect(await cache.run('range', latest, { versionScope: store })).toEqual({ revenue: 99 });
    expect(latest).toHaveBeenCalledTimes(1);
  });
});
