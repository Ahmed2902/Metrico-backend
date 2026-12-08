import { prisma } from '../../../lib/prisma.js';
import { parseHistoryImport, type HistoryImportState } from './bosta-history.state.js';

export type DueConnection = { id: string; storeId: string; credentialCiphertext: string };

/**
 * State lives in `settings.historyImport` (no migration). Writes are single `jsonb_set` statements so they never
 * replace the rest of `settings` (`verifiedAt`).
 */
export class BostaHistoryRepository {
  async find(storeId: string) {
    const row = await prisma.courierConnection.findUnique({
      where: { storeId_provider: { storeId, provider: 'BOSTA' } },
      select: { id: true, storeId: true, status: true, credentialCiphertext: true, lastSyncedAt: true, settings: true },
    });
    if (!row) return null;
    const settings = (row.settings ?? {}) as { historyImport?: unknown };
    return { ...row, historyImport: parseHistoryImport(settings.historyImport) };
  }

  async write(connectionId: string, state: HistoryImportState) {
    await prisma.$executeRaw`
      UPDATE "CourierConnection"
      SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{historyImport}', ${JSON.stringify(state)}::jsonb, true),
          "updatedAt" = now()
      WHERE id = ${connectionId}::uuid`;
  }

  /**
   * Takes the run for one worker. Compare-and-set on the lease so two workers (or "Start" pressed twice) never
   * read the same pages. Returns false if someone else holds it or there is nothing to run.
   */
  async acquireLease(connectionId: string, until: Date): Promise<boolean> {
    const count = await prisma.$executeRaw`
      UPDATE "CourierConnection"
      SET settings = jsonb_set(settings, '{historyImport,leaseUntil}', to_jsonb(${until.toISOString()}::text), true),
          "updatedAt" = now()
      WHERE id = ${connectionId}::uuid
        AND status = 'ACTIVE'
        AND settings #>> '{historyImport,status}' IN ('RUNNING', 'PAUSED')
        AND (
          settings #>> '{historyImport,leaseUntil}' IS NULL
          OR (settings #>> '{historyImport,leaseUntil}')::timestamptz < now()
        )`;
    return count === 1;
  }

  async releaseLease(connectionId: string) {
    await prisma.$executeRaw`
      UPDATE "CourierConnection"
      SET settings = settings #- '{historyImport,leaseUntil}', "updatedAt" = now()
      WHERE id = ${connectionId}::uuid AND settings ? 'historyImport'`;
  }

  /** Imports that can run now: running, or paused with the wait over. Oldest update first. */
  listDue(limit: number): Promise<DueConnection[]> {
    return prisma.$queryRaw<DueConnection[]>`
      SELECT id, "storeId", "credentialCiphertext"
      FROM "CourierConnection"
      WHERE provider = 'BOSTA' AND status = 'ACTIVE'
        AND (
          settings #>> '{historyImport,status}' = 'RUNNING'
          OR (
            settings #>> '{historyImport,status}' = 'PAUSED'
            AND COALESCE((settings #>> '{historyImport,pausedUntil}')::timestamptz, now()) <= now()
          )
        )
        AND (
          settings #>> '{historyImport,leaseUntil}' IS NULL
          OR (settings #>> '{historyImport,leaseUntil}')::timestamptz < now()
        )
      ORDER BY (settings #>> '{historyImport,updatedAt}') ASC
      LIMIT ${limit}`;
  }

  async markReauthRequired(connectionId: string) {
    await prisma.courierConnection.updateMany({
      where: { id: connectionId, status: 'ACTIVE' },
      data: { status: 'REAUTH_REQUIRED', lastSyncStatus: 'FAILED', lastSyncError: 'Bosta no longer accepts the API key' },
    });
  }
}

export const bostaHistoryRepository = new BostaHistoryRepository();
