import { PGlite } from '@electric-sql/pglite';
import { AppError } from '../../errors/app-error.js';
import { demoSchema } from '../../generated/demo-schema.js';
import { PrismaClient } from '../../generated/prisma/client.js';
import { livePrisma } from '../../lib/prisma.js';
import { seedDemo, type DemoCatalog } from './demo.fixture.js';
import { demoAdapter } from './pglite-adapter.js';

export async function readDemoCatalog(storeId: string): Promise<DemoCatalog> {
  const store = await livePrisma.store.findUnique({
    where: { id: storeId },
    select: {
      id: true,
      name: true,
      shopifyShopId: true,
      myshopifyDomain: true,
      currencyCode: true,
      ianaTimezone: true,
    },
  });
  if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
  const products = await livePrisma.product.findMany({
    where: { storeId, deletedAt: null, variants: { some: { storeId, deletedAt: null } } },
    select: {
      id: true,
      shopifyProductId: true,
      title: true,
      handle: true,
      variants: {
        where: { storeId, deletedAt: null },
        select: { id: true, shopifyVariantId: true, title: true, price: true, sku: true },
        orderBy: { id: 'asc' },
        take: 2,
      },
    },
    orderBy: { id: 'asc' },
    take: 6,
  });
  return { store, products };
}

export async function createDemoDataset(catalog: DemoCatalog, now = new Date()) {
  const db = new PGlite();
  const client = new PrismaClient({ adapter: demoAdapter(db) });
  try {
    await db.exec(demoSchema);
    await seedDemo(client, catalog, now);
    return {
      client,
      async close() {
        await client.$disconnect();
        await db.close();
      },
    };
  } catch (error) {
    await client.$disconnect();
    await db.close();
    throw error;
  }
}

type Dataset = Awaited<ReturnType<typeof createDemoDataset>>;
type Entry = { dataset: Promise<Dataset>; users: number; usedAt: number; fingerprint: string };
const entries = new Map<string, Entry>();
const MAX_DATASETS = 1;
const TTL_MS = 15 * 60_000;

/** Bounded, short-lived memory only. Nothing is seeded in merchant PostgreSQL or Redis. */
export async function acquireDemoDataset(storeId: string) {
  // Catalog is re-read before reuse: deleted/replaced product identities cannot linger in the demo.
  const catalog = await readDemoCatalog(storeId);
  if (!catalog.products.length)
    throw new AppError(
      'Sync at least one Shopify product and variant to explore demo data.',
      409,
      'DEMO_CATALOG_REQUIRED',
    );
  const fingerprint = JSON.stringify(catalog) + new Date().toISOString().slice(0, 10);
  let entry = entries.get(storeId);
  if (
    entry &&
    (entry.fingerprint !== fingerprint || Date.now() - entry.usedAt > TTL_MS) &&
    entry.users === 0
  ) {
    entries.delete(storeId);
    await (await entry.dataset).close();
    entry = undefined;
  }
  if (!entry) {
    for (const [key, item] of entries) {
      if (item.users === 0 && (entries.size >= MAX_DATASETS || Date.now() - item.usedAt > TTL_MS)) {
        entries.delete(key);
        await (await item.dataset).close();
      }
    }
    if (entries.size >= MAX_DATASETS)
      throw new AppError('Demo data is busy. Please retry in a moment.', 503, 'DEMO_BUSY');
    entry = { dataset: createDemoDataset(catalog), users: 0, usedAt: Date.now(), fingerprint };
    entries.set(storeId, entry);
    const pending = entry;
    void entry.dataset.catch(() => {
      if (entries.get(storeId) === pending) entries.delete(storeId);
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
            entries.get(storeId) === acquired &&
            acquired.users === 0 &&
            acquired.usedAt === releasedAt
          ) {
            entries.delete(storeId);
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
