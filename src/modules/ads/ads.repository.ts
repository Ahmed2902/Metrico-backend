import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';

const num = (v: Prisma.Decimal | string | number | bigint | null) => (v === null ? 0 : Number(v));

export interface FirstPartyResultRow {
  provider: string | null;
  orders: number;
  revenue: number;
}

export interface RegionRow {
  regionKey: string | null;
  orders: number;
  revenue: number;
}

export interface CourierRegionRow {
  regionKey: string | null;
  shipments: number;
  delivered: number;
  returned: number;
  failed: number;
}

/** Read-only queries for the Ads screen (AHM-194). Orders are genuine ones: no test, no cancelled, store currency. */
export class AdsRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  /**
   * Orders credited to an ad channel by the first-party attribution evidence (current version only, paid touches),
   * and how many of the period's orders have any evidence at all, so a thin result is visible as thin.
   */
  async firstPartyResults(storeId: string, from: Date, to: Date, currency: string) {
    const [rows, coverage] = await Promise.all([
      prisma.$queryRaw<Array<{ provider: string | null; orders: bigint; revenue: Prisma.Decimal | null }>>(Prisma.sql`
        SELECT e."provider" AS provider, COUNT(*) AS orders, COALESCE(SUM(o."currentTotalAmount"), 0) AS revenue
        FROM "OrderAttributionEvidence" e
        JOIN "Order" o ON o."id" = e."orderId"
        WHERE e."storeId" = ${storeId}::uuid AND e."supersededAt" IS NULL AND e."state" = 'ATTRIBUTED' AND e."paid" = TRUE
          AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
        GROUP BY e."provider"`),
      prisma.$queryRaw<Array<{ total: bigint; with_evidence: bigint }>>(Prisma.sql`
        SELECT COUNT(*) AS total,
               COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "OrderAttributionEvidence" e WHERE e."orderId" = o."id" AND e."supersededAt" IS NULL)) AS with_evidence
        FROM "Order" o
        WHERE o."storeId" = ${storeId}::uuid AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}`),
    ]);
    return {
      rows: rows.map((r): FirstPartyResultRow => ({ provider: r.provider, orders: num(r.orders), revenue: num(r.revenue) })),
      totalOrders: num(coverage[0]?.total ?? 0n),
      ordersWithEvidence: num(coverage[0]?.with_evidence ?? 0n),
    };
  }

  /** Orders and order value per region key. Orders with no region row come back under a null key. */
  async ordersByRegion(storeId: string, from: Date, to: Date, currency: string): Promise<RegionRow[]> {
    const rows = await prisma.$queryRaw<Array<{ region_key: string | null; orders: bigint; revenue: Prisma.Decimal | null }>>(Prisma.sql`
      SELECT r."regionKey" AS region_key, COUNT(*) AS orders, COALESCE(SUM(o."currentTotalAmount"), 0) AS revenue
      FROM "Order" o
      LEFT JOIN "OrderRegion" r ON r."orderId" = o."id"
      WHERE o."storeId" = ${storeId}::uuid AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE AND o."cancelledAt" IS NULL AND o."currencyCode" = ${currency}
      GROUP BY r."regionKey"`);
    return rows.map((r) => ({ regionKey: r.region_key, orders: num(r.orders), revenue: num(r.revenue) }));
  }

  async courierConnected(storeId: string): Promise<boolean> {
    return (await prisma.courierConnection.count({ where: { storeId, status: 'ACTIVE' } })) > 0;
  }

  /** Delivery outcomes of forward shipments linked to orders in the window, by the order's region. */
  async courierOutcomesByRegion(storeId: string, from: Date, to: Date): Promise<CourierRegionRow[]> {
    const rows = await prisma.$queryRaw<Array<{ region_key: string | null; shipments: bigint; delivered: bigint; returned: bigint; failed: bigint }>>(Prisma.sql`
      SELECT r."regionKey" AS region_key,
             COUNT(*) AS shipments,
             COUNT(*) FILTER (WHERE s."status" = 'DELIVERED') AS delivered,
             COUNT(*) FILTER (WHERE s."status" IN ('RETURN_IN_PROGRESS', 'RETURNED')) AS returned,
             COUNT(*) FILTER (WHERE s."status" = 'DELIVERY_FAILED') AS failed
      FROM "CourierShipment" s
      JOIN "Order" o ON o."id" = s."linkedOrderId" AND o."storeId" = s."storeId"
      LEFT JOIN "OrderRegion" r ON r."orderId" = o."id"
      WHERE s."storeId" = ${storeId}::uuid AND s."kind" = 'FORWARD' AND s."status" <> 'CANCELLED' AND s."successorShipmentId" IS NULL
        AND o."shopifyCreatedAt" BETWEEN ${from} AND ${to} AND o."isTest" = FALSE
      GROUP BY r."regionKey"`);
    return rows.map((r) => ({ regionKey: r.region_key, shipments: num(r.shipments), delivered: num(r.delivered), returned: num(r.returned), failed: num(r.failed) }));
  }
}
