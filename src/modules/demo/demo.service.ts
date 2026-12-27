import { PGlite } from '@electric-sql/pglite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { AppError } from '../../errors/app-error.js';
import { demoSchema } from '../../generated/demo-schema.js';
import { PrismaClient } from '../../generated/prisma/client.js';
import { productImageUrl } from '../../lib/product-image.js';
import { demoContext } from '../../lib/data-mode.js';
import type { DemoScenario } from './demo.courier.js';
import { seedDemo, type DemoCatalog } from './demo.fixture.js';
import { demoAdapter } from './pglite-adapter.js';
import { DEMO_PRODUCT_LIMIT } from './demo.config.js';
import { demoCatalogRepository, type DemoCatalogRepository } from './demo.repository.js';

export async function readDemoCatalog(
  storeId: string,
  repository: DemoCatalogRepository = demoCatalogRepository,
): Promise<DemoCatalog> {
  const store = await repository.findStore(storeId);
  if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
  const products = await repository.findProducts(storeId);
  return {
    store,
    products: products.map(({ rawJson, ...product }) => ({
      ...product,
      imageUrl: productImageUrl(rawJson),
    })),
  };
}

export type DemoDatasetStep = (dataset: { storeId: string; now: Date }) => Promise<unknown>;
const demoDatasetSteps: DemoDatasetStep[] = [];

/** Registers work to run inside a freshly seeded demo dataset (the demo layer cannot import the modules that own it). Steps run in the order they were registered. */
export function registerDemoDatasetStep(step: DemoDatasetStep): void {
  demoDatasetSteps.push(step);
}

export async function createDemoDataset(catalog: DemoCatalog, now = new Date(), scenario: DemoScenario = 'no-courier') {
  const directory = await mkdtemp(join(tmpdir(), 'metrico-demo-'));
  const db = new PGlite(directory, {
    startParams: [
      ...PGlite.defaultStartParams,
      '-c',
      'shared_buffers=16MB',
      '-c',
      'work_mem=2MB',
      '-c',
      'maintenance_work_mem=16MB',
    ],
  });
  const client = new PrismaClient({ adapter: demoAdapter(db) });
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      try {
        await client.$disconnect();
      } finally {
        try {
          await db.close();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    })());
  try {
    // Prisma prefixes each complete DDL block with a Create/Add comment. Yield
    // between blocks so cold schema setup cannot starve API health probes.
    for (const statement of demoSchema.split(/(?=^-- (?:Create|Add))/m)) {
      if (statement.trim()) await db.exec(statement);
      await setImmediate();
    }
    await seedDemo(
      client,
      {
        store: catalog.store,
        products: catalog.products.slice(0, DEMO_PRODUCT_LIMIT).map((product) => ({
          ...product,
          variants: product.variants.slice(0, 1),
        })),
      },
      now,
      scenario,
    );
    // Nothing collects statistics by itself in this database. Without them the planner guesses, and the reads below and every
    // demo page take about twice as long.
    await db.exec('ANALYZE');
    // The demo database has no worker, so steps registered by the app (such as building per-line economics) run once here.
    await demoContext.run({ client }, async () => {
      for (const step of demoDatasetSteps) await step({ storeId: catalog.store.id, now });
    });
    // Again, for the rows the steps wrote.
    if (demoDatasetSteps.length > 0) await db.exec('ANALYZE');
    return { client, close };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

type Dataset = Awaited<ReturnType<typeof createDemoDataset>>;
type Entry = { dataset: Promise<Dataset>; users: number; usedAt: number; fingerprint: string };
const entries = new Map<string, Entry>();
/** One per store and scenario, so a store open on both scenarios (or two tabs) is not refused. Idle ones are evicted first. */
const MAX_DATASETS = 3;
const TTL_MS = 15 * 60_000;

/** Short-lived isolated temporary storage. Never seeds merchant PostgreSQL or Redis. */
export async function acquireDemoDataset(storeId: string, scenario: DemoScenario = 'no-courier') {
  // Catalog is re-read before reuse: deleted/replaced product identities cannot linger in the demo.
  const catalog = await readDemoCatalog(storeId);
  if (!catalog.products.length)
    throw new AppError(
      'Sync at least one Shopify product and variant to explore demo data.',
      409,
      'DEMO_CATALOG_REQUIRED',
    );
  const fingerprint = JSON.stringify(catalog) + new Date().toISOString().slice(0, 10);
  // One dataset per store and scenario: asking for the other scenario never reuses the first one's data.
  const key = `${storeId}:${scenario}`;
  let entry = entries.get(key);
  if (
    entry &&
    (entry.fingerprint !== fingerprint || Date.now() - entry.usedAt > TTL_MS) &&
    entry.users === 0
  ) {
    entries.delete(key);
    await (await entry.dataset).close();
    entry = undefined;
  }
  if (!entry) {
    for (const [otherKey, item] of entries) {
      if (item.users === 0 && (entries.size >= MAX_DATASETS || Date.now() - item.usedAt > TTL_MS)) {
        entries.delete(otherKey);
        await (await item.dataset).close();
      }
    }
    if (entries.size >= MAX_DATASETS)
      throw new AppError('Demo data is busy. Please retry in a moment.', 503, 'DEMO_BUSY');
    entry = { dataset: createDemoDataset(catalog, new Date(), scenario), users: 0, usedAt: Date.now(), fingerprint };
    entries.set(key, entry);
    const pending = entry;
    void entry.dataset.catch(() => {
      if (entries.get(key) === pending) entries.delete(key);
    });
  }
  entry.users++;
  try {
    const dataset = await entry.dataset;
    const acquired = entry;
    return {
      client: dataset.client,
      release() {
        acquired.users--;
        acquired.usedAt = Date.now();
        const releasedAt = acquired.usedAt;
        const timer = setTimeout(() => {
          if (
            entries.get(key) === acquired &&
            acquired.users === 0 &&
            acquired.usedAt === releasedAt
          ) {
            entries.delete(key);
            void acquired.dataset.then((item) => item.close()).catch(() => undefined);
          }
        }, TTL_MS);
        timer.unref();
      },
    };
  } catch (error) {
    entry.users--;
    throw error;
  }
}
