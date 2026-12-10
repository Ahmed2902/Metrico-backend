import type { AnalyticsRangeQuery } from '../../analytics-core/index.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { AppError } from '../../../errors/app-error.js';
import { prisma } from '../../../lib/prisma.js';
import { resolveAnalyticsWindows } from '../../../lib/store-dates.js';
import { DEVICE_CLASSES } from '../device-class.js';

type Row = { device: string | null; sessions: bigint | number; purchases: bigint | number };

const n = (value: bigint | number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Sessions and linked purchases per device class for sessions that started in the window (AHM-247).
 * Sessions from before capture began have no class. They are returned as `notCaptured`, never folded into
 * UNKNOWN (header missing or unreadable) and never counted as 0.
 */
export async function readDeviceBreakdown(storeId: string, query: AnalyticsRangeQuery, now = new Date()) {
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { ianaTimezone: true } });
  if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
  const window = resolveAnalyticsWindows(query, store.ianaTimezone, now).current;

  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT
      session."deviceClass" AS device,
      COUNT(*) AS sessions,
      COUNT(purchase."id") AS purchases
    FROM "StorefrontSession" session
    LEFT JOIN "Order" purchase
      ON purchase."id" = session."orderId"
      AND purchase."storeId" = session."storeId"
      AND purchase."isTest" = FALSE
      AND purchase."cancelledAt" IS NULL
    WHERE session."storeId" = ${storeId}::uuid
      AND session."eventCount" > 0
      AND session."startedAt" BETWEEN ${window.instantFrom} AND ${window.instantTo}
    GROUP BY session."deviceClass"
  `);

  const byDevice = new Map(rows.map((r) => [r.device, r]));
  const row = (device: string | null) => {
    const found = byDevice.get(device);
    return { sessions: found ? n(found.sessions) : 0, linkedPurchaseSessions: found ? n(found.purchases) : 0 };
  };
  const captured = DEVICE_CLASSES.map((deviceClass) => ({ deviceClass, ...row(deviceClass) }));
  const notCaptured = row(null);
  const total = captured.reduce((sum, r) => sum + r.sessions, 0) + notCaptured.sessions;
  return {
    window,
    devices: captured,
    notCaptured,
    totalSessions: total,
    methodology: {
      source: 'STRIDE_FIRST_PARTY_BEHAVIOR_PLUS_SHOPIFY_LINKED_ORDERS',
      deviceClass:
        'Class of the shopper browser from the collector request. The raw user agent is not stored. Sessions from before capture began are reported as notCaptured, not as a device.',
      linkedPurchaseSessions: 'Sessions linked to a non-test, non-cancelled Shopify order by exact order identity.',
    },
  };
}
