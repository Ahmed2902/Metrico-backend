import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../../errors/app-error.js';
import { PrismaClient } from '../../generated/prisma/client.js';
import { productImageUrl } from '../../lib/product-image.js';
import { demoContext } from '../../lib/data-mode.js';
import type { DemoScenario } from './demo.courier.js';
import { seedDemo, type DemoCatalog } from './demo.fixture.js';
import { copyDemoTemplate, openDemoDatabase } from './demo.template.js';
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

/** The dataset in a directory: a copy of the empty one, or one that was filled earlier. */
function openDataset(directory: string) {
  const db = openDemoDatabase(directory);
  const client = new PrismaClient({ adapter: demoAdapter(db) });
  let closing: Promise<void> | undefined;
  /** `keep` leaves the files, to open them again. */
  const close = ({ keep = false } = {}) =>
    (closing ??= (async () => {
      try {
        await client.$disconnect();
      } finally {
        try {
          await db.close();
        } finally {
          if (!keep) await rm(directory, { recursive: true, force: true });
        }
      }
    })());
  return { db, client, close, directory };
}

export async function createDemoDataset(catalog: DemoCatalog, now = new Date(), scenario: DemoScenario = 'no-courier') {
  const directory = await mkdtemp(join(tmpdir(), 'metrico-demo-'));
  await copyDemoTemplate(directory);
  const { db, client, close } = openDataset(directory);
  try {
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
    return { client, close, directory };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

type Dataset = Pick<ReturnType<typeof openDataset>, 'client' | 'close' | 'directory'>;
type Entry = { dataset: Promise<Dataset>; users: number; usedAt: number; builtAt: number; fingerprint: string };
const entries = new Map<string, Entry>();
/** One per store and scenario, so a store open on both scenarios is not refused. Idle ones are evicted first. The live server has 1 GB for everything: three do not fit. */
const MAX_DATASETS = 2;
const TTL_MS = 15 * 60_000;

/** Datasets nobody has open now, closed but still on disk: opening one again takes a second, filling one up to a minute. */
const kept = new Map<string, { directory: string; fingerprint: string; builtAt: number }>();
const MAX_KEPT = 4;
/** After this the demo's "today" is too long ago. */
const KEEP_MS = 2 * 60 * 60_000;

async function forget(key: string) {
  const old = kept.get(key);
  kept.delete(key);
  if (old) await rm(old.directory, { recursive: true, force: true });
}

/** Closes a dataset that is no longer open to anyone, and keeps its files while they are of use. */
async function putAway(key: string, entry: Entry) {
  const dataset = await entry.dataset;
  const keep = Date.now() - entry.builtAt < KEEP_MS;
  await dataset.close({ keep });
  if (!keep) return;
  await forget(key);
  kept.set(key, { directory: dataset.directory, fingerprint: entry.fingerprint, builtAt: entry.builtAt });
  for (const oldest of [...kept.keys()].slice(0, Math.max(0, kept.size - MAX_KEPT))) await forget(oldest);
}

/** The dataset of this store and scenario: the one on disk when it is still right, or a new one. */
async function takeOrCreate(key: string, entry: Pick<Entry, 'fingerprint' | 'builtAt'>, create: () => Promise<Dataset>): Promise<Dataset> {
  const old = kept.get(key);
  if (old && old.fingerprint === entry.fingerprint && Date.now() - old.builtAt < KEEP_MS) {
    kept.delete(key);
    entry.builtAt = old.builtAt;
    const dataset = openDataset(old.directory);
    try {
      await dataset.db.waitReady;
      return dataset;
    } catch {
      await dataset.close().catch(() => undefined);
    }
  }
  await forget(key);
  return create();
}

/** Datasets are built one after the other: two at once would need the memory of both builds together, and slow down every page. */
let building: Promise<unknown> = Promise.resolve();
function buildInTurn(build: () => Promise<Dataset>): Promise<Dataset> {
  const next = building.then(build);
  building = next.catch(() => undefined);
  return next;
}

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
    await putAway(key, entry);
    entry = undefined;
  }
  if (!entry) {
    for (const [otherKey, item] of entries) {
      if (item.users === 0 && (entries.size >= MAX_DATASETS || Date.now() - item.usedAt > TTL_MS)) {
        entries.delete(otherKey);
        await putAway(otherKey, item);
      }
    }
    if (entries.size >= MAX_DATASETS)
      throw new AppError('Demo data is busy. Please retry in a moment.', 503, 'DEMO_BUSY');
    const pending: Entry = { dataset: undefined!, users: 0, usedAt: Date.now(), builtAt: Date.now(), fingerprint };
    pending.dataset = buildInTurn(() => takeOrCreate(key, pending, () => createDemoDataset(catalog, new Date(), scenario)));
    entry = pending;
    entries.set(key, entry);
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
            void putAway(key, acquired).catch(() => undefined);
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
