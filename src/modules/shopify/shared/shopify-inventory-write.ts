import type { Prisma } from '../../../generated/prisma/client.js';
import type { ShopifyInventorySnapshotSource } from '../shopify.types.js';

type Db = Pick<Prisma.TransactionClient, '$executeRaw'>;
type SnapshotRow = {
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
  observedAt: Date;
};

/** Store transitions and at most one observation of unchanged quantities per UTC day. */
export async function appendInventorySnapshots(
  db: Db,
  rows: SnapshotRow[],
  source: ShopifyInventorySnapshotSource,
) {
  if (!rows.length) return;
  await db.$executeRaw`
    INSERT INTO "InventorySnapshot" (id, "inventoryItemId", "locationId", available, incoming,
      committed, "onHand", reserved, damaged, "safetyStock", "qualityControl", "observedAt", source)
    SELECT gen_random_uuid(), r."inventoryItemId", r."locationId", r.available, r.incoming,
      r.committed, r."onHand", r.reserved, r.damaged, r."safetyStock", r."qualityControl", r."observedAt",
      ${source}::"InventorySnapshotSource"
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r(
      "inventoryItemId" uuid, "locationId" uuid, available int, incoming int, committed int,
      "onHand" int, reserved int, damaged int, "safetyStock" int, "qualityControl" int, "observedAt" timestamp)
    WHERE NOT COALESCE((
      SELECT s."createdAt" >= date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        AND ROW(s.available,s.incoming,s.committed,s."onHand",s.reserved,s.damaged,s."safetyStock",s."qualityControl")
          IS NOT DISTINCT FROM ROW(r.available,r.incoming,r.committed,r."onHand",r.reserved,r.damaged,r."safetyStock",r."qualityControl")
      FROM "InventorySnapshot" s WHERE s."inventoryItemId" = r."inventoryItemId" AND s."locationId" = r."locationId"
      ORDER BY s."createdAt" DESC, s.id DESC LIMIT 1
    ), false)
  `;
}
