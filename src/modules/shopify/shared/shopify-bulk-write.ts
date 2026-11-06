import type { Prisma } from '../../../generated/prisma/client.js';

// Catalog entity UPSERTs live in the explicitly PostgreSQL-specific module because Prisma Client
// cannot express a heterogeneous page UPSERT with different update values per row. Re-export them
// here temporarily for existing callers while keeping all raw SQL physically isolated.
export {
  bulkUpsertCollections,
  bulkUpsertInventoryItems,
  bulkUpsertProducts,
  bulkUpsertVariants,
} from './shopify-postgres-bulk-upsert.js';

export type ShopifyInventoryLevelClient = Pick<Prisma.TransactionClient, '$executeRaw'>;

export interface InventoryLevelBulkRow {
  inventoryItemId: string;
  locationId: string;
  available: number;
  incoming: number;
  committed: number;
  onHand: number;
  reserved: number;
  damaged: number;
  safetyStock: number;
  qualityControl: number;
  sourceUpdatedAt: Date | null;
}

/**
 * Preserve existing inventory rows with a single heterogeneous upsert. Deleting/recreating the
 * page would manufacture source changes on every identical sync.
 */
export async function bulkReplaceInventoryLevels(
  db: ShopifyInventoryLevelClient,
  rows: InventoryLevelBulkRow[],
  reconciledAt: Date,
): Promise<void> {
  if (rows.length === 0) return;

  const unique = [
    ...new Map(rows.map((row) => [`${row.inventoryItemId}:${row.locationId}`, row])).values(),
  ];
  await db.$executeRaw`
    INSERT INTO "InventoryLevelCurrent" (id, "inventoryItemId", "locationId", available, incoming,
      committed, "onHand", reserved, damaged, "safetyStock", "qualityControl", "sourceUpdatedAt", "lastReconciledAt", "updatedAt")
    SELECT gen_random_uuid(), r."inventoryItemId", r."locationId", r.available, r.incoming,
      r.committed, r."onHand", r.reserved, r.damaged, r."safetyStock", r."qualityControl", r."sourceUpdatedAt", ${reconciledAt}, CURRENT_TIMESTAMP
    FROM jsonb_to_recordset(${JSON.stringify(unique)}::jsonb) AS r(
      "inventoryItemId" uuid, "locationId" uuid, available int, incoming int, committed int,
      "onHand" int, reserved int, damaged int, "safetyStock" int, "qualityControl" int, "sourceUpdatedAt" timestamp)
    ON CONFLICT ("inventoryItemId", "locationId") DO UPDATE SET
      available = EXCLUDED.available, incoming = EXCLUDED.incoming, committed = EXCLUDED.committed,
      "onHand" = EXCLUDED."onHand", reserved = EXCLUDED.reserved, damaged = EXCLUDED.damaged,
      "safetyStock" = EXCLUDED."safetyStock", "qualityControl" = EXCLUDED."qualityControl",
      "sourceUpdatedAt" = EXCLUDED."sourceUpdatedAt", "lastReconciledAt" = EXCLUDED."lastReconciledAt", "updatedAt" = CURRENT_TIMESTAMP
  `;
}
