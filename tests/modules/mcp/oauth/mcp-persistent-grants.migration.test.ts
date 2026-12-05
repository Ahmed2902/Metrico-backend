import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('removes scheduled expiry from active grants without restoring expired or revoked access', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE "McpRefreshToken" (
        "id" text PRIMARY KEY, "expiresAt" timestamp NOT NULL, "revokedAt" timestamp
      );
      INSERT INTO "McpRefreshToken" VALUES
        ('active', CURRENT_TIMESTAMP + INTERVAL '1 day', NULL),
        ('expired', CURRENT_TIMESTAMP - INTERVAL '1 day', NULL),
        ('revoked', CURRENT_TIMESTAMP + INTERVAL '1 day', CURRENT_TIMESTAMP);
    `);
    await db.exec(
      readFileSync(
        new URL(
          '../../../../prisma/migrations/20261024100000_persistent_mcp_grants/migration.sql',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    const result = await db.query<{ id: string; persistent: boolean }>(
      'SELECT "id", "expiresAt" IS NULL AS persistent FROM "McpRefreshToken" ORDER BY "id"',
    );
    expect(result.rows).toEqual([
      { id: 'active', persistent: true },
      { id: 'expired', persistent: false },
      { id: 'revoked', persistent: false },
    ]);
    // New persistent grants can be inserted after migration.
    await db.exec(`INSERT INTO "McpRefreshToken" VALUES ('new', NULL, NULL)`);
  } finally {
    await db.close();
  }
}, 15_000); // A cold PGlite WASM boot can exceed Vitest's 5-second default on CI.
