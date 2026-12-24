import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { DELIVERY_PROVIDERS, IDENTIFIER_KINDS, LATE_AFTER_HOURS, type DeliveryRow, type DeliveryProvider, type DestinationRow, type IdentifierKind, type OrderGapDailyRow, type OrderGapRow } from './delivery-health.model.js';

const num = (v: bigint | number | null | undefined) => Number(v ?? 0);
const PROVIDER_VALUES = Prisma.sql`(VALUES ('META'), ('TIKTOK'), ('GOOGLE_ADS'))`;

/** Read-only queries behind event delivery health (AHM-235). Counts only: no identifier, order id or error text leaves here. */
export class DeliveryHealthRepository {
  storeSettings(storeId: string) {
    return prisma.store.findUnique({ where: { id: storeId }, select: { currencyCode: true, ianaTimezone: true } });
  }

  /** Delivery records grouped by store-local day, platform, event, status and reason. Test deliveries are excluded. */
  async deliveryRows(storeId: string, from: Date, to: Date, timeZone: string, now: Date): Promise<DeliveryRow[]> {
    const lateAfter = `${LATE_AFTER_HOURS} hours`;
    const rows = await prisma.$queryRaw<
      Array<{ day: string; provider: DeliveryProvider; eventName: string; status: DeliveryRow['status']; reasonCode: string | null; n: bigint; late: bigint; overdue: bigint; measured: bigint } & Record<IdentifierKind, bigint>>
    >(Prisma.sql`
      SELECT to_char(("eventAt" AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS day,
        "provider"::text AS provider, "eventName", "status"::text AS status, "reasonCode",
        COUNT(*) AS n,
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "deliveredAt" IS NOT NULL AND "deliveredAt" - "eventAt" > ${lateAfter}::interval) AS late,
        COUNT(*) FILTER (WHERE "status" IN ('PENDING', 'PROCESSING', 'RETRY') AND "eventAt" < ${now}::timestamp - ${lateAfter}::interval) AS overdue,
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "matchCoverage" IS NOT NULL) AS measured,
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "matchCoverage"->>'clickId' = 'true') AS "clickId",
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "matchCoverage"->>'browserId' = 'true') AS "browserId",
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "matchCoverage"->>'email' = 'true') AS email,
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "matchCoverage"->>'phone' = 'true') AS phone,
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "matchCoverage"->>'externalId' = 'true') AS "externalId",
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "matchCoverage"->>'userAgent' = 'true') AS "userAgent",
        COUNT(*) FILTER (WHERE "status" = 'DELIVERED' AND "matchCoverage"->>'ip' = 'true') AS ip
      FROM "ConversionDelivery"
      WHERE "storeId" = ${storeId}::uuid AND "isTestDelivery" = FALSE AND "eventAt" BETWEEN ${from} AND ${to}
      GROUP BY 1, 2, 3, 4, 5`);
    return rows.map((r) => ({
      day: r.day,
      provider: r.provider,
      eventName: r.eventName,
      status: r.status,
      reasonCode: r.reasonCode,
      count: num(r.n),
      late: num(r.late),
      overdue: num(r.overdue),
      measured: num(r.measured),
      identifiers: Object.fromEntries(IDENTIFIER_KINDS.map((kind) => [kind, num(r[kind])])) as Record<IdentifierKind, number>,
    }));
  }

  /**
   * Shopify orders in the window and what became of each one's purchase per platform. An order counts from the moment
   * the current Shopify installation started, because earlier orders were never in scope for delivery.
   */
  async orderGap(storeId: string, from: Date, to: Date): Promise<OrderGapRow[]> {
    const rows = await prisma.$queryRaw<Array<{ provider: DeliveryProvider; orders: bigint; accepted: bigint; waiting: bigint; failed: bigint; excluded: bigint; notQueued: bigint }>>(Prisma.sql`
      WITH orders AS (
        SELECT o.id FROM "Order" o JOIN "ShopifyConnection" c ON c."storeId" = o."storeId" AND c.status = 'ACTIVE'
        WHERE o."storeId" = ${storeId}::uuid AND NOT o."isTest" AND o."cancelledAt" IS NULL
          AND COALESCE(o."processedAt", o."shopifyCreatedAt") BETWEEN GREATEST(${from}, c."installedAt") AND ${to}
      ), states AS (
        SELECT p.column1 AS provider, o.id,
          COALESCE(BOOL_OR(d.status = 'DELIVERED'), FALSE) AS accepted,
          COALESCE(BOOL_OR(d.status IN ('PENDING', 'PROCESSING', 'RETRY')), FALSE) AS waiting,
          COALESCE(BOOL_OR(d.status = 'DEAD'), FALSE) AS dead,
          COALESCE(BOOL_OR(d.status = 'SKIPPED'), FALSE) AS skipped,
          COUNT(d.id) > 0 AS queued
        FROM orders o CROSS JOIN ${PROVIDER_VALUES} p
        LEFT JOIN "ConversionDelivery" d ON d."sourceOrderId" = o.id AND d."storeId" = ${storeId}::uuid
          AND d.provider::text = p.column1 AND NOT d."isTestDelivery" AND d."eventName" = 'PURCHASE'
        GROUP BY p.column1, o.id
      ) SELECT provider,
        COUNT(*) AS orders,
        COUNT(*) FILTER (WHERE accepted) AS accepted,
        COUNT(*) FILTER (WHERE NOT accepted AND waiting) AS waiting,
        COUNT(*) FILTER (WHERE NOT accepted AND NOT waiting AND dead) AS failed,
        COUNT(*) FILTER (WHERE NOT accepted AND NOT waiting AND NOT dead AND skipped) AS excluded,
        COUNT(*) FILTER (WHERE NOT queued) AS "notQueued"
      FROM states GROUP BY provider`);
    return rows.map((r) => ({ provider: r.provider, orders: num(r.orders), accepted: num(r.accepted), waiting: num(r.waiting), failed: num(r.failed), excluded: num(r.excluded), notQueued: num(r.notQueued) }));
  }

  /**
   * The same purchase gap, split by store-local order day. It reads Shopify orders, so it has a row for every day the store
   * had orders whether or not a platform ever received a purchase: the daily graph must not depend on delivery records.
   */
  async orderGapDaily(storeId: string, from: Date, to: Date, timeZone: string): Promise<OrderGapDailyRow[]> {
    const rows = await prisma.$queryRaw<Array<{ day: string; provider: DeliveryProvider; orders: bigint; accepted: bigint; waiting: bigint; failed: bigint }>>(Prisma.sql`
      WITH orders AS (
        SELECT o.id, to_char((COALESCE(o."processedAt", o."shopifyCreatedAt") AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS day
        FROM "Order" o JOIN "ShopifyConnection" c ON c."storeId" = o."storeId" AND c.status = 'ACTIVE'
        WHERE o."storeId" = ${storeId}::uuid AND NOT o."isTest" AND o."cancelledAt" IS NULL
          AND COALESCE(o."processedAt", o."shopifyCreatedAt") BETWEEN GREATEST(${from}, c."installedAt") AND ${to}
      ), states AS (
        SELECT p.column1 AS provider, o.id, o.day,
          COALESCE(BOOL_OR(d.status = 'DELIVERED'), FALSE) AS accepted,
          COALESCE(BOOL_OR(d.status IN ('PENDING', 'PROCESSING', 'RETRY')), FALSE) AS waiting,
          COALESCE(BOOL_OR(d.status = 'DEAD'), FALSE) AS dead
        FROM orders o CROSS JOIN ${PROVIDER_VALUES} p
        LEFT JOIN "ConversionDelivery" d ON d."sourceOrderId" = o.id AND d."storeId" = ${storeId}::uuid
          AND d.provider::text = p.column1 AND NOT d."isTestDelivery" AND d."eventName" = 'PURCHASE'
        GROUP BY p.column1, o.id, o.day
      ) SELECT day, provider,
        COUNT(*) AS orders,
        COUNT(*) FILTER (WHERE accepted) AS accepted,
        COUNT(*) FILTER (WHERE NOT accepted AND waiting) AS waiting,
        COUNT(*) FILTER (WHERE NOT accepted AND NOT waiting AND dead) AS failed
      FROM states GROUP BY day, provider ORDER BY day`);
    return rows.map((r) => ({ day: r.day, provider: r.provider, orders: num(r.orders), accepted: num(r.accepted), waiting: num(r.waiting), failed: num(r.failed) }));
  }

  /** Active destinations per platform and the mode they run in. */
  async destinations(storeId: string): Promise<DestinationRow[]> {
    const rows = await prisma.conversionDestination.findMany({ where: { storeId, status: 'ACTIVE' }, select: { provider: true, configJson: true } });
    return DELIVERY_PROVIDERS.map((provider) => {
      const mine = rows.filter((r) => r.provider === provider);
      const modes = mine.map((r) => ((r.configJson as Record<string, unknown> | null)?.deliveryMode as string | undefined) ?? 'LIVE');
      const mode = mine.length === 0 ? null : modes.includes('LIVE') ? 'LIVE' : modes.includes('SHADOW') ? 'SHADOW' : 'PAUSED';
      return { provider, active: mine.length, mode };
    });
  }
}
