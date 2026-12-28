import { PGlite, type PGliteOptions } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { demoSchema } from '../../generated/demo-schema.js';

/**
 * An empty demo database with every table, to copy. Creating one from nothing takes some 320 MB and freezes the process for seconds,
 * each time, and the live server has 1 GB and half a processor for everything. `npm run build` puts one in `dist` (scripts/build-demo-template.mjs);
 * without it, in development and tests, the first demo of this schema makes one in the temporary directory.
 */
const BUILT = fileURLToPath(new URL('../../demo-template', import.meta.url));

const OPTIONS: PGliteOptions = {
  startParams: [...PGlite.defaultStartParams, '-c', 'shared_buffers=16MB', '-c', 'work_mem=2MB', '-c', 'maintenance_work_mem=16MB'],
};

export const openDemoDatabase = (directory: string) => new PGlite(directory, OPTIONS);

export async function writeDemoTemplate(directory: string): Promise<void> {
  const db = openDemoDatabase(directory);
  try {
    // Prisma prefixes each complete DDL block with a Create/Add comment. Yield between blocks so this cannot starve health probes.
    // Tables without a crash log: a demo that did not close well is thrown away, and filling them takes a third less time.
    for (const statement of demoSchema.replace(/^CREATE TABLE /gm, 'CREATE UNLOGGED TABLE ').split(/(?=^-- (?:Create|Add))/m)) {
      if (statement.trim()) await db.exec(statement);
      await setImmediate();
    }
  } finally {
    await db.close();
  }
}

let ready: Promise<string> | undefined;
async function template(): Promise<string> {
  if (existsSync(BUILT)) return BUILT;
  const shared = join(tmpdir(), `metrico-demo-template-${createHash('sha256').update(`unlogged\n${demoSchema}`).digest('hex').slice(0, 16)}`);
  if (existsSync(shared)) return shared;
  const own = await mkdtemp(join(tmpdir(), 'metrico-demo-template-new-'));
  await writeDemoTemplate(own);
  try {
    await rename(own, shared);
  } catch (error) {
    // Another process was first.
    if (!existsSync(shared)) throw error;
    await rm(own, { recursive: true, force: true });
  }
  return shared;
}

/** Copies the empty database into an existing directory. */
export async function copyDemoTemplate(directory: string): Promise<void> {
  ready ??= template().catch((error) => {
    ready = undefined;
    throw error;
  });
  await cp(await ready, directory, { recursive: true });
}
