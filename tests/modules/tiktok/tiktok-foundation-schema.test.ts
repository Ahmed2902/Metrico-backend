import { describe, expect, it } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;

describeDatabase('TikTok foundation database schema', () => {
  it('keeps the scopes array non-null and no longer stores selection as arrays', async () => {
    const columns = await prisma.$queryRaw<Array<{ column_name: string; is_nullable: string }>>`
      SELECT column_name, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'AdConnection'
        AND column_name IN ('selectedAccountIds', 'selectedCatalogIds', 'scopes')
      ORDER BY column_name
    `;

    // Selection moved to a `selected` flag on the account and catalog rows (one fact, stored once).
    expect(columns.map((column) => column.column_name)).toEqual(['scopes']);
    expect(columns[0]!.is_nullable).toBe('NO');
  });
});
