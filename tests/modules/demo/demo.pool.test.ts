import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PrismaClient } from '../../../src/generated/prisma/client.js';
import { demoId } from '../../../src/modules/demo/demo.fixture.js';
import { demoCatalogRepository } from '../../../src/modules/demo/demo.repository.js';
import { acquireDemoDataset, prepareDemoDataset } from '../../../src/modules/demo/demo.service.js';
import { copyDemoTemplate, openDemoDatabase } from '../../../src/modules/demo/demo.template.js';
import { demoAdapter } from '../../../src/modules/demo/pglite-adapter.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('the demo next to the live app', () => {
  it('lets the rest of the server work between its queries, asked for one by one or all at once', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'metrico-demo-test-'));
    await copyDemoTemplate(directory);
    const db = openDemoDatabase(directory);
    const client = new PrismaClient({ adapter: demoAdapter(db) });
    try {
      await client.store.count();
      let turns = 0;
      const others = setInterval(() => turns++, 1);
      const during = async (work: () => Promise<unknown>) => {
        const before = turns;
        const started = performance.now();
        await work();
        return { turns: turns - before, tenths: (performance.now() - started) / 100 };
      };
      const oneByOne = await during(async () => {
        for (let i = 0; i < 300; i++) await client.store.count({ where: { name: `one ${i}` } });
      });
      const together = await during(() => Promise.all(Array.from({ length: 300 }, (_, i) => client.store.count({ where: { name: `together ${i}` } }))));
      const inTransaction = await during(() => client.$transaction(async (tx) => {
        for (let i = 0; i < 300; i++) await tx.store.count({ where: { name: `inside ${i}` } });
      }, { timeout: 30_000 }));
      clearInterval(others);
      // At least twice in every tenth of a second. Before, it was not once in all of the work.
      for (const run of [oneByOne, together, inTransaction]) expect(run.turns).toBeGreaterThan(run.tenths * 2);
      // Reads asked for while a transaction is open wait for it, and it for none of them.
      const [, count] = await Promise.all([client.$transaction(async (tx) => { await tx.store.count(); await tx.store.count(); }), client.store.count()]);
      expect(count).toBe(0);
    } finally {
      await client.$disconnect();
      await db.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it('opens a dataset again from disk instead of filling a new one, and a new one the next day', async () => {
    const storeId = demoId('pool-store');
    vi.spyOn(demoCatalogRepository, 'findStore').mockResolvedValue({ id: storeId, name: 'Pool', shopifyShopId: '1', myshopifyDomain: 'pool.myshopify.com', currencyCode: 'USD', ianaTimezone: 'UTC' } as never);
    vi.spyOn(demoCatalogRepository, 'findProducts').mockResolvedValue([{ id: demoId('pool-product'), shopifyProductId: 'gid://shopify/Product/1', title: 'Pool', handle: 'pool', rawJson: null, variants: [{ id: demoId('pool-variant'), shopifyVariantId: 'gid://shopify/ProductVariant/1', title: 'Default', price: 50, sku: 'P' }] }] as never);
    const start = Date.UTC(2026, 11, 20, 10);
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    const mark = async (scenario: 'courier' | 'no-courier', name?: string) => {
      const dataset = await acquireDemoDataset(storeId, scenario);
      try {
        if (name) await dataset.client.store.update({ where: { id: storeId }, data: { name } });
        return (await dataset.client.store.findUniqueOrThrow({ where: { id: storeId } })).name;
      } finally {
        dataset.release();
      }
    };
    await mark('no-courier', 'the first one');
    // Idle for longer than it stays open: closed, and the same data opened again.
    vi.setSystemTime(start + 16 * 60_000);
    expect(await mark('no-courier')).toBe('the first one');
    // Hours later the same day it is still the same one.
    vi.setSystemTime(start + 12 * 60 * 60_000);
    expect(await mark('no-courier')).toBe('the first one');
    // The next day it is made again, before anyone asks.
    vi.setSystemTime(start + 24 * 60 * 60_000);
    expect(await prepareDemoDataset(storeId, 'no-courier')).toBe('FILLED');
    expect(await prepareDemoDataset(storeId, 'no-courier')).toBe('READY');
    const opened = performance.now();
    expect(await mark('no-courier')).not.toBe('the first one');
    // Opened from disk, not filled while someone waits.
    expect(performance.now() - opened).toBeLessThan(5_000);
  }, 120_000);

  it('gives a read again only while nothing was written', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'metrico-demo-test-'));
    await copyDemoTemplate(directory);
    const db = openDemoDatabase(directory);
    const client = new PrismaClient({ adapter: demoAdapter(db) });
    const asked = vi.spyOn(db, 'query');
    const store = (n: number) => ({ id: demoId(`answers:${n}`), name: `Store ${n}`, shopifyShopId: String(n), myshopifyDomain: `answers-${n}.myshopify.com`, currencyCode: 'USD', ianaTimezone: 'UTC' });
    try {
      await client.store.create({ data: store(1) });
      asked.mockClear();
      const [first, second] = await Promise.all([client.store.findMany(), client.store.findMany()]);
      expect(await client.store.findMany()).toEqual(first);
      expect(second).toEqual(first);
      expect(asked).toHaveBeenCalledTimes(1);
      // What one reader does to its answer is not seen by the next.
      first[0]!.name = 'changed by the reader';
      expect((await client.store.findMany())[0]!.name).toBe('Store 1');
      // A write is seen at once, also inside its own transaction, and one that is taken back leaves nothing.
      await client.store.create({ data: store(2) });
      expect(await client.store.count()).toBe(2);
      await client.$transaction(async (tx) => {
        await tx.store.create({ data: store(3) });
        expect(await tx.store.count()).toBe(3);
        throw new Error('taken back');
      }).catch(() => undefined);
      expect(await client.store.count()).toBe(2);
      // The time is never remembered.
      const now = () => client.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
      expect((await now())[0]!.at.getTime()).toBeLessThanOrEqual((await now())[0]!.at.getTime());
      asked.mockClear();
      await now();
      await now();
      expect(asked).toHaveBeenCalledTimes(2);
    } finally {
      await client.$disconnect();
      await db.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it('copies a template and leaves the template as it was', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'metrico-demo-test-'));
    await copyDemoTemplate(directory);
    expect(await readdir(directory)).toContain('PG_VERSION');
    expect(existsSync(join(directory, 'postmaster.pid'))).toBe(false);
    await rm(directory, { recursive: true, force: true });
  });
});
