import { env } from '../../config/env.js';
import type { Prisma } from '../../generated/prisma/client.js';

export const EXTERNAL_PAYLOAD_RETENTION_DAYS = 7;
const CLEANUP_BATCH_SIZE = 1_000;
const CLEANUP_MAX_BATCHES = 10;

/** Optional diagnostic copies only. Webhook inboxes and normalized commerce are independent. */
export async function recordExternalPayload(
  db: Pick<Prisma.TransactionClient, 'externalPayload'>,
  data: Prisma.ExternalPayloadUncheckedCreateInput,
) {
  if (!env.EXTERNAL_PAYLOAD_LOGGING_ENABLED) return null;
  // Callers only await completion. Never send the saved JSON back across the database connection.
  return db.externalPayload.create({ data, select: { id: true } });
}

/** Daily maintenance: bounded server-side deletes, without fetching JSON or IDs into the worker. */
export async function cleanupExternalPayloads(
  db: Pick<Prisma.TransactionClient, '$executeRaw'>,
  now = new Date(),
) {
  const cutoff = new Date(now.getTime() - EXTERNAL_PAYLOAD_RETENTION_DAYS * 86_400_000);
  let total = 0;
  for (let batch = 0; batch < CLEANUP_MAX_BATCHES; batch += 1) {
    const removed = await db.$executeRaw`
      DELETE FROM "ExternalPayload"
      WHERE id IN (
        SELECT p.id FROM "ExternalPayload" p WHERE p."receivedAt" < ${cutoff}
          AND p."webhookDeliveryId" IS NULL
          AND (p."syncRunId" IS NULL OR EXISTS (
            SELECT 1 FROM "SyncRun" s WHERE s.id = p."syncRunId"
              AND s.status IN ('SUCCEEDED', 'FAILED', 'PARTIAL')
              AND s."finishedAt" < ${cutoff}
              AND s."activeQueueKey" IS NULL
              AND s."leaseToken" IS NULL AND s."leaseExpiresAt" IS NULL
          ))
        LIMIT ${CLEANUP_BATCH_SIZE}
      )
    `;
    total += removed;
    if (removed < CLEANUP_BATCH_SIZE) break;
  }
  return total;
}
