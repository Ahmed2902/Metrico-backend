import { PGlite } from '@electric-sql/pglite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { AppError } from '../../errors/app-error.js';
import { demoSchema } from '../../generated/demo-schema.js';
import { PrismaClient } from '../../generated/prisma/client.js';
import { livePrisma } from '../../lib/prisma.js';
import { productImageUrl } from '../../lib/product-image.js';
import { seedDemo, type DemoCatalog } from './demo.fixture.js';
import { demoAdapter } from './pglite-adapter.js';
import { DEMO_PRODUCT_LIMIT } from './demo.config.js';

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
      rawJson: true,
      variants: {
        where: { storeId, deletedAt: null },
        select: { id: true, shopifyVariantId: true, title: true, price: true, sku: true },
        orderBy: { id: 'asc' },
        take: 1,
      },
    },
    orderBy: { id: 'asc' },
    take: DEMO_PRODUCT_LIMIT,
  });
  return {
    store,
    products: products.map(({ rawJson, ...product }) => ({
      ...product,
      imageUrl: productImageUrl(rawJson),
    })),
  };
}

export async function createDemoDataset(catalog: DemoCatalog, now = new Date()) {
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
    );
    return { client, close };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

type Dataset = Awaited<ReturnType<typeof createDemoDataset>>;
type Entry = { dataset: Promise<Dataset>; users: number; usedAt: number; fingerprint: string };
const entries = new Map<string, Entry>();
const MAX_DATASETS = 1;
const TTL_MS = 15 * 60_000;

/** Short-lived isolated temporary storage. Never seeds merchant PostgreSQL or Redis. */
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
