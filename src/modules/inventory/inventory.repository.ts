import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { LevelFacts, LocationFacts, SnapshotFacts, StockState } from './inventory.model.js';

export type InventorySort = 'title' | 'available_asc' | 'available_desc' | 'onHand_desc';

export interface InventoryPageRow {
  inventoryItemId: string;
  variantId: string;
  productId: string;
  productTitle: string;
  productStatus: string;
  variantTitle: string;
  displayName: string | null;
  sku: string | null;
  tracked: boolean;
  countedLevels: number;
}

const num = (v: bigint | number | null) => (v === null ? 0 : Number(v));

/** Read-only inventory queries, plus the one merchant setting (which locations count). */
export class InventoryRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  async locations(storeId: string): Promise<LocationFacts[]> {
    const rows = await prisma.location.findMany({
      where: { storeId },
      select: { id: true, name: true, isActive: true, deletedAt: true, fulfillsOnlineOrders: true, countsTowardStock: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows;
  }

  async setLocationSetting(storeId: string, locationId: string, countsTowardStock: boolean | null) {
    const result = await prisma.location.updateMany({ where: { id: locationId, storeId }, data: { countsTowardStock } });
    return result.count > 0;
  }

  /** Counts of items by state, for the summary above the list. `countedIds` are the locations that count. */
  async stateCounts(storeId: string, countedIds: string[]): Promise<Record<StockState, number>> {
    const rows = await prisma.$queryRaw<Array<{ state: StockState; items: bigint }>>(Prisma.sql`
      SELECT CASE WHEN NOT s.tracked THEN 'UNTRACKED' WHEN s.counted = 0 THEN 'NO_COUNTED_LOCATION' ELSE 'KNOWN' END AS state, COUNT(*) AS items
      FROM (
        SELECT ii."tracked" AS tracked, COUNT(lv."id") FILTER (WHERE lv."locationId" = ANY(${countedIds}::uuid[])) AS counted
        FROM "InventoryItem" ii
        JOIN "ProductVariant" v ON v."id" = ii."variantId" AND v."deletedAt" IS NULL
        JOIN "Product" p ON p."id" = v."productId" AND p."deletedAt" IS NULL
        LEFT JOIN "InventoryLevelCurrent" lv ON lv."inventoryItemId" = ii."id"
        WHERE ii."storeId" = ${storeId}::uuid AND ii."deletedAt" IS NULL
        GROUP BY ii."id"
      ) s
      GROUP BY 1`);
    const out: Record<StockState, number> = { KNOWN: 0, UNTRACKED: 0, NO_COUNTED_LOCATION: 0 };
    for (const r of rows) out[r.state] = num(r.items);
    return out;
  }

  /** Totals over tracked variants that have a counted location. Variants with unknown stock are not in them. */
  async knownTotals(storeId: string, countedIds: string[]) {
    const rows = await prisma.$queryRaw<Array<{ variants: bigint; available: bigint | null; on_hand: bigint | null; committed: bigint | null; incoming: bigint | null; oversold: bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS variants, SUM(t.available) AS available, SUM(t.on_hand) AS on_hand, SUM(t.committed) AS committed, SUM(t.incoming) AS incoming,
             COUNT(*) FILTER (WHERE t.available < 0) AS oversold
      FROM (
        SELECT SUM(lv."available") AS available, SUM(lv."onHand") AS on_hand, SUM(lv."committed") AS committed, SUM(lv."incoming") AS incoming
        FROM "InventoryItem" ii
        JOIN "ProductVariant" v ON v."id" = ii."variantId" AND v."deletedAt" IS NULL
        JOIN "Product" p ON p."id" = v."productId" AND p."deletedAt" IS NULL
        JOIN "InventoryLevelCurrent" lv ON lv."inventoryItemId" = ii."id" AND lv."locationId" = ANY(${countedIds}::uuid[])
        WHERE ii."storeId" = ${storeId}::uuid AND ii."deletedAt" IS NULL AND ii."tracked"
        GROUP BY ii."id"
      ) t`);
    const r = rows[0];
    return { variants: num(r?.variants ?? 0n), available: num(r?.available ?? null), onHand: num(r?.on_hand ?? null), committed: num(r?.committed ?? null), incoming: num(r?.incoming ?? null), oversold: num(r?.oversold ?? 0n) };
  }

  async page(input: { storeId: string; countedIds: string[]; search?: string; state?: StockState; sort: InventorySort; page: number; limit: number; variantId?: string }) {
    const search = input.search?.trim().toLowerCase() ?? '';
    const searchSql = search
      ? Prisma.sql`AND (position(${search} in lower(p."title")) > 0 OR position(${search} in lower(v."title")) > 0 OR position(${search} in lower(COALESCE(v."displayName", ''))) > 0 OR position(${search} in lower(COALESCE(ii."sku", v."sku", ''))) > 0)`
      : Prisma.empty;
    const variantSql = input.variantId ? Prisma.sql`AND v."id" = ${input.variantId}::uuid` : Prisma.empty;
    const stateSql =
      input.state === 'UNTRACKED' ? Prisma.sql`HAVING NOT ii."tracked"`
      : input.state === 'KNOWN' ? Prisma.sql`HAVING ii."tracked" AND COUNT(lv."id") FILTER (WHERE lv."locationId" = ANY(${input.countedIds}::uuid[])) > 0`
      : input.state === 'NO_COUNTED_LOCATION' ? Prisma.sql`HAVING ii."tracked" AND COUNT(lv."id") FILTER (WHERE lv."locationId" = ANY(${input.countedIds}::uuid[])) = 0`
      : Prisma.empty;
    // Unknown quantities (untracked, or nothing counted) always sort last, and tie among themselves by title.
    const unknownLast = Prisma.sql`(NOT ii."tracked" OR COUNT(lv."id") FILTER (WHERE lv."locationId" = ANY(${input.countedIds}::uuid[])) = 0)`;
    const countedAvailable = Prisma.sql`CASE WHEN ${unknownLast} THEN 0 ELSE SUM(lv."available") FILTER (WHERE lv."locationId" = ANY(${input.countedIds}::uuid[])) END`;
    const countedOnHand = Prisma.sql`CASE WHEN ${unknownLast} THEN 0 ELSE SUM(lv."onHand") FILTER (WHERE lv."locationId" = ANY(${input.countedIds}::uuid[])) END`;
    const orderSql =
      input.sort === 'available_asc' ? Prisma.sql`ORDER BY ${unknownLast} ASC, ${countedAvailable} ASC, p."title" ASC, v."id" ASC`
      : input.sort === 'available_desc' ? Prisma.sql`ORDER BY ${unknownLast} ASC, ${countedAvailable} DESC, p."title" ASC, v."id" ASC`
      : input.sort === 'onHand_desc' ? Prisma.sql`ORDER BY ${unknownLast} ASC, ${countedOnHand} DESC, p."title" ASC, v."id" ASC`
      : Prisma.sql`ORDER BY p."title" ASC, v."position" ASC NULLS LAST, v."id" ASC`;
    const base = Prisma.sql`
      FROM "InventoryItem" ii
      JOIN "ProductVariant" v ON v."id" = ii."variantId" AND v."deletedAt" IS NULL
      JOIN "Product" p ON p."id" = v."productId" AND p."deletedAt" IS NULL
      LEFT JOIN "InventoryLevelCurrent" lv ON lv."inventoryItemId" = ii."id"
      WHERE ii."storeId" = ${input.storeId}::uuid AND ii."deletedAt" IS NULL ${searchSql} ${variantSql}
      GROUP BY ii."id", v."id", p."id"
      ${stateSql}`;
    const [rows, total] = await Promise.all([
      prisma.$queryRaw<Array<{ inventory_item_id: string; variant_id: string; product_id: string; product_title: string; product_status: string; variant_title: string; display_name: string | null; sku: string | null; tracked: boolean; counted_levels: bigint }>>(Prisma.sql`
        SELECT ii."id" AS inventory_item_id, v."id" AS variant_id, p."id" AS product_id, p."title" AS product_title, p."status" AS product_status,
               v."title" AS variant_title, v."displayName" AS display_name, COALESCE(ii."sku", v."sku") AS sku, ii."tracked" AS tracked,
               COUNT(lv."id") FILTER (WHERE lv."locationId" = ANY(${input.countedIds}::uuid[])) AS counted_levels
        ${base}
        ${orderSql}
        LIMIT ${input.limit} OFFSET ${(input.page - 1) * input.limit}`),
      prisma.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`SELECT COUNT(*) AS total FROM (SELECT ii."id" ${base}) t`),
    ]);
    return {
      total: num(total[0]?.total ?? 0n),
      items: rows.map((r): InventoryPageRow => ({
        inventoryItemId: r.inventory_item_id, variantId: r.variant_id, productId: r.product_id, productTitle: r.product_title, productStatus: r.product_status,
        variantTitle: r.variant_title, displayName: r.display_name, sku: r.sku, tracked: r.tracked, countedLevels: num(r.counted_levels),
      })),
    };
  }

  /** Current levels of the given items, with the location name. */
  async levels(inventoryItemIds: string[]) {
    if (inventoryItemIds.length === 0) return new Map<string, Array<LevelFacts & { locationName: string }>>();
    const rows = await prisma.inventoryLevelCurrent.findMany({
      where: { inventoryItemId: { in: inventoryItemIds } },
      select: { inventoryItemId: true, locationId: true, available: true, onHand: true, committed: true, incoming: true, updatedAt: true, sourceUpdatedAt: true, location: { select: { name: true } } },
    });
    const out = new Map<string, Array<LevelFacts & { locationName: string }>>();
    for (const r of rows) {
      const list = out.get(r.inventoryItemId) ?? [];
      list.push({ locationId: r.locationId, locationName: r.location.name, available: r.available, onHand: r.onHand, committed: r.committed, incoming: r.incoming, updatedAt: r.sourceUpdatedAt ?? r.updatedAt });
      out.set(r.inventoryItemId, list);
    }
    for (const list of out.values()) list.sort((a, b) => a.locationName.localeCompare(b.locationName) || a.locationId.localeCompare(b.locationId));
    return out;
  }

  /**
   * Snapshots of one item up to `to`, bounded below by the last observation per location at or before `from`, so a
   * period that starts on a quiet day still knows what the stock was.
   */
  async snapshots(inventoryItemId: string, from: Date, to: Date): Promise<SnapshotFacts[]> {
    const rows = await prisma.$queryRaw<Array<{ location_id: string; observed_at: Date; available: number; on_hand: number; committed: number; incoming: number }>>(Prisma.sql`
      SELECT s."locationId" AS location_id, s."observedAt" AS observed_at, s."available" AS available, s."onHand" AS on_hand, s."committed" AS committed, s."incoming" AS incoming
      FROM "InventorySnapshot" s
      WHERE s."inventoryItemId" = ${inventoryItemId}::uuid AND s."observedAt" <= ${to} AND (
        s."observedAt" >= ${from}
        OR s."observedAt" = (SELECT MAX(x."observedAt") FROM "InventorySnapshot" x WHERE x."inventoryItemId" = s."inventoryItemId" AND x."locationId" = s."locationId" AND x."observedAt" < ${from})
      )
      ORDER BY s."observedAt" ASC`);
    return rows.map((r) => ({ locationId: r.location_id, observedAt: r.observed_at, available: r.available, onHand: r.on_hand, committed: r.committed, incoming: r.incoming }));
  }
}
