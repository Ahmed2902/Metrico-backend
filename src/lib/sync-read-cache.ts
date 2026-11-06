import { createHash } from 'node:crypto';
import { prisma } from './prisma.js';
import { isDemoData } from './data-mode.js';
import { InFlightCoalescer } from './in-flight-coalescer.js';

/** Persistent, generation-scoped results. Time and page refreshes never invalidate source data. */
export class SyncReadCache {
  private readonly reads = new InFlightCoalescer(250);

  constructor(private readonly namespace: string) {}

  run<T>(
    key: string,
    loader: () => Promise<T>,
    options: { fresh?: boolean; versionScope?: string } = {},
  ): Promise<T> {
    if (isDemoData()) return loader();
    const storeId = options.versionScope ?? key;
    const keyHash = createHash('sha256').update(key).digest('hex');
    return this.reads.run(`${storeId}:${keyHash}`, async () => {
      // Read the revision and result in one statement. A stale concurrent writer can only save
      // under its old revision; it can never overwrite the result for newer provider data.
      const rows = await prisma.$queryRaw<
        { revision: bigint; payload: T | null; cached: boolean }[]
      >`
        SELECT COALESCE(r.revision, 0)::bigint AS revision, c.payload, c."keyHash" IS NOT NULL AS cached
        FROM "Store" s
        LEFT JOIN "StoreDataRevision" r ON r."storeId" = s.id
        LEFT JOIN "AnalyticsReadCache" c ON c."storeId" = s.id
          AND c.namespace = ${this.namespace} AND c."keyHash" = ${keyHash}
          AND c.revision = COALESCE(r.revision, 0)
        WHERE s.id = ${storeId}::uuid
      `;
      if (rows[0]?.cached) return rows[0].payload as T;
      const revision = rows[0]?.revision ?? 0n;
      const value = await loader();
      // The cache contains API-safe JSON (including dates/decimal/bigint conversions).
      const payload = JSON.stringify(value, (_key, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      );
      await prisma.$executeRaw`
        INSERT INTO "AnalyticsReadCache" ("storeId", namespace, "keyHash", revision, payload)
        SELECT ${storeId}::uuid, ${this.namespace}, ${keyHash}, ${revision}, ${payload}::jsonb
        FROM "Store" s LEFT JOIN "StoreDataRevision" r ON r."storeId" = s.id
        WHERE s.id = ${storeId}::uuid AND COALESCE(r.revision, 0) = ${revision}
        ON CONFLICT ("storeId", namespace, "keyHash") DO UPDATE
          SET revision = EXCLUDED.revision, payload = EXCLUDED.payload
          WHERE "AnalyticsReadCache".revision <= EXCLUDED.revision
      `;
      return value;
    });
  }

  // Source mutations advance the authoritative SQL revision in the same transaction. Legacy
  // completion hooks intentionally cannot invalidate results for an unchanged sync.
  async invalidate(_storeId: string): Promise<void> {}
}
