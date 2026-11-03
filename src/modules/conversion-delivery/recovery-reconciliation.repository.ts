import { prisma } from '../../lib/prisma.js';
import type { AdvertisingProvider } from '../../generated/prisma/client.js';

export const RECOVERY_COHORT_LIMIT = 500;
type DeliverySummary = {
  provider: AdvertisingProvider;
  records: number;
  queuedOrders: number;
  acceptedOrders: number;
  pending: number;
  processing: number;
  retrying: number;
  accepted: number;
  terminal: number;
  skipped: number;
  shadow: number;
  measuredAcceptances: number;
  averageAcceptanceDelaySeconds: number | null;
  coveragePrepared: number;
  clickId: number;
  browserId: number;
  email: number;
  phone: number;
  externalId: number;
  ip: number;
  userAgent: number;
};

// Fixed order cohort and queue state are read from the same database snapshot.
// Only aggregates leave the delivery query; no click IDs, hashes or errors are read.
export async function readRecoveryCohort(storeId: string, from: Date, to: Date) {
  return prisma.$transaction(
    async (tx) => {
      const connection = await tx.shopifyConnection.findUnique({
        where: { storeId },
        select: { status: true, installedAt: true },
      });
      const orders =
        connection?.status === 'ACTIVE'
          ? await tx.order.findMany({
              where: {
                storeId,
                isTest: false,
                OR: [
                  {
                    processedAt: {
                      gte: new Date(Math.max(+from, +connection.installedAt)),
                      lt: to,
                    },
                  },
                  {
                    processedAt: null,
                    shopifyCreatedAt: {
                      gte: new Date(Math.max(+from, +connection.installedAt)),
                      lt: to,
                    },
                  },
                ],
              },
              orderBy: [{ shopifyCreatedAt: 'desc' }, { id: 'desc' }],
              take: RECOVERY_COHORT_LIMIT + 1,
              select: {
                id: true,
                sourceName: true,
                isB2B: true,
                cancelledAt: true,
                isTest: true,
                purchaseFacts: true,
                recoveryEventId: true,
                checkoutTokenHash: true,
              },
            })
          : [];
      const truncated = orders.length > RECOVERY_COHORT_LIMIT;
      const cohort = orders.slice(0, RECOVERY_COHORT_LIMIT);
      const ids = cohort.map((o) => o.id);
      if (!ids.length || !connection)
        return { connection, orders: cohort, truncated, deliveries: [], reasons: [] };
      const deliveries = await tx.$queryRaw<DeliverySummary[]>`
      SELECT d.provider,
        COUNT(*)::int AS records,
        COUNT(DISTINCT d."sourceOrderId")::int AS "queuedOrders",
        COUNT(DISTINCT d."sourceOrderId") FILTER (WHERE d.status = 'DELIVERED')::int AS "acceptedOrders",
        COUNT(*) FILTER (WHERE d.status = 'PENDING')::int AS pending,
        COUNT(*) FILTER (WHERE d.status = 'PROCESSING')::int AS processing,
        COUNT(*) FILTER (WHERE d.status = 'RETRY')::int AS retrying,
        COUNT(*) FILTER (WHERE d.status = 'DELIVERED')::int AS accepted,
        COUNT(*) FILTER (WHERE d.status = 'DEAD')::int AS terminal,
        COUNT(*) FILTER (WHERE d.status = 'SKIPPED' AND d."reasonCode" IS DISTINCT FROM 'SHADOW_MODE')::int AS skipped,
        COUNT(*) FILTER (WHERE d.status = 'SKIPPED' AND d."reasonCode" = 'SHADOW_MODE')::int AS shadow,
        COUNT(*) FILTER (WHERE d.status = 'DELIVERED' AND d."deliveredAt" >= d."eventAt")::int AS "measuredAcceptances",
        (AVG(EXTRACT(EPOCH FROM (d."deliveredAt" - d."eventAt")))
          FILTER (WHERE d.status = 'DELIVERED' AND d."deliveredAt" >= d."eventAt"))::float8 AS "averageAcceptanceDelaySeconds",
        COUNT(*) FILTER (WHERE jsonb_typeof(d."matchCoverage") = 'object')::int AS "coveragePrepared",
        COUNT(*) FILTER (WHERE d."matchCoverage"->'clickId' = 'true'::jsonb)::int AS "clickId",
        COUNT(*) FILTER (WHERE d."matchCoverage"->'browserId' = 'true'::jsonb)::int AS "browserId",
        COUNT(*) FILTER (WHERE d."matchCoverage"->'email' = 'true'::jsonb)::int AS email,
        COUNT(*) FILTER (WHERE d."matchCoverage"->'phone' = 'true'::jsonb)::int AS phone,
        COUNT(*) FILTER (WHERE d."matchCoverage"->'externalId' = 'true'::jsonb)::int AS "externalId",
        COUNT(*) FILTER (WHERE d."matchCoverage"->'ip' = 'true'::jsonb)::int AS ip,
        COUNT(*) FILTER (WHERE d."matchCoverage"->'userAgent' = 'true'::jsonb)::int AS "userAgent"
      FROM "ConversionDelivery" d
      WHERE d."storeId" = ${storeId}::uuid AND d."sourceOrderId" = ANY(${ids}::uuid[])
        AND d."sourceGenerationAt" = ${connection.installedAt}
        AND d."isTestDelivery" = FALSE AND d."eventName" = 'PURCHASE'
      GROUP BY d.provider`;
      const reasons = await tx.conversionDelivery.groupBy({
        by: ['provider', 'reasonCode'],
        where: {
          storeId,
          sourceOrderId: { in: ids },
          sourceGenerationAt: connection.installedAt,
          isTestDelivery: false,
          eventName: 'PURCHASE',
          reasonCode: { not: null },
        },
        _count: { _all: true },
      });
      return { connection, orders: cohort, truncated, deliveries, reasons };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}
