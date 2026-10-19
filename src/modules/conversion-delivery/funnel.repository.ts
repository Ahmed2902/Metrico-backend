import { loadRoutingSummaries, routingKey } from './source-routing.js';
import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { billingService } from '../billing/billing.service.js';

export function storefrontEventKey(storeId: string, eventId: string) {
  return `stride:event:${createHash('sha256')
    .update(JSON.stringify([storeId, eventId]))
    .digest('hex')}`;
}
type FunnelCursor = { receivedAt: Date; id: string; destinationId: string };
// A bounded sweep advances even over temporarily ineligible tenants. This is only
// a scheduling hint: restart/wrap safely replays candidates using durable uniqueness.
let sweepCursor: FunnelCursor | null = null;

export async function enqueueFunnelEvents(limit = 200, makeOnly = false) {
  const selectCandidates = (cursor: FunnelCursor | null) =>
    prisma.$queryRaw<
      Array<{
        id: string;
        storeId: string;
        destinationId: string;
        provider: 'META' | 'TIKTOK';
        generation: Date;
        receivedAt: Date;
        deliveryMode: string | null;
      }>
    >(Prisma.sql`
    SELECT e."id", e."storeId", e."receivedAt", dest."id" AS "destinationId", dest."provider", conn."installedAt" AS "generation", dest."configJson"->>'deliveryMode' AS "deliveryMode"
    FROM "StorefrontEvent" e
    JOIN "ShopifyConnection" conn ON conn."storeId" = e."storeId" AND conn."status" = 'ACTIVE'
    JOIN "ConversionDestination" dest ON dest."storeId" = e."storeId" AND dest."status" = 'ACTIVE'
      AND dest."provider" IN ('META', 'TIKTOK') AND dest."configJson"->>'funnelEvents' = 'true'
    WHERE (dest."provider" <> 'TIKTOK' OR e."eventName" <> 'PAGE_VIEW')
      ${makeOnly ? Prisma.sql`AND dest."provider"='META' AND dest."configJson"->>'authSource'='MAKE_CONNECTION'` : Prisma.empty}
      AND e."eventName" IN ('PAGE_VIEW', 'PRODUCT_VIEW', 'ADD_TO_CART', 'BEGIN_CHECKOUT')
      AND e."adSharingAllowed" = TRUE AND e."consentState" IN ('GRANTED', 'NOT_REQUIRED')
      AND e."eventAt" >= conn."installedAt" AND e."eventAt" >= NOW() - INTERVAL '48 hours'
      AND e."retentionExpiresAt" > NOW()
      AND ((dest."provider" = 'META' AND e."metaClickId" IS NOT NULL)
        OR (dest."provider" = 'TIKTOK' AND e."tiktokClickId" IS NOT NULL)
        OR (e."browserMatchCiphertext" IS NOT NULL AND e."browserMatchExpiresAt" > NOW()))
      AND NOT EXISTS (SELECT 1 FROM "StorefrontConsentWithdrawal" w WHERE w."storeId" = e."storeId" AND w."revokedBefore" >= e."eventAt" AND (w."scopeKey" = 'session:' || e."sessionId" OR w."scopeKey" = 'visitor:' || e."anonymousVisitorId"))
      AND NOT EXISTS (SELECT 1 FROM "ConversionDelivery" d WHERE d."destinationId" = dest."id" AND d."sourceEventId" = e."id")
      ${cursor ? Prisma.sql`AND (e."receivedAt", e."id", dest."id") > (${cursor.receivedAt}, ${cursor.id}::uuid, ${cursor.destinationId}::uuid)` : Prisma.empty}
    ORDER BY e."receivedAt", e."id", dest."id" LIMIT ${Math.min(Math.max(Math.trunc(limit), 1), 1000)}
  `);
  let candidates = await selectCandidates(sweepCursor);
  if (!candidates.length && sweepCursor) {
    sweepCursor = null;
    candidates = await selectCandidates(null);
  }
  const last = candidates.at(-1);
  if (last)
    sweepCursor = { receivedAt: last.receivedAt, id: last.id, destinationId: last.destinationId };
  const events = await prisma.storefrontEvent.findMany({
    where: { id: { in: candidates.map((c) => c.id) }, adSharingAllowed: true },
  });
  const byId = new Map(events.map((e) => [e.id, e]));
  const routeInputs = candidates.flatMap((c) => {
    const e = byId.get(c.id);
    return e
      ? [
          {
            storeId: c.storeId,
            sourceEventId: c.id,
            sourceGenerationAt: c.generation,
            eventAt: e.eventAt,
          },
        ]
      : [];
  });
  const routes = await loadRoutingSummaries(routeInputs);
  const permitted = new Map<string, boolean>();
  let enqueued = 0;
  for (const candidate of candidates) {
    const key = `${candidate.storeId}:${candidate.provider}`;
    if (!permitted.has(key)) {
      try {
        await billingService.requireAdProviderReadOnly(candidate.storeId, candidate.provider);
        permitted.set(key, true);
      } catch {
        permitted.set(key, false);
      }
    }
    if (!permitted.get(key)) continue;
    const event = byId.get(candidate.id);
    if (!event) continue;
    const routing = routes.get(
      routingKey({
        storeId: candidate.storeId,
        sourceEventId: event.id,
        sourceGenerationAt: candidate.generation,
        eventAt: event.eventAt,
      }),
    );
    if (!routing?.eligibleProviders.includes(candidate.provider)) continue;
    const result = await prisma.conversionDelivery.createMany({
      data: [
        {
          storeId: event.storeId,
          destinationId: candidate.destinationId,
          provider: candidate.provider,
          routingEvidence: routing,
          eventKey: storefrontEventKey(event.storeId, event.eventId),
          eventName: event.eventName,
          sourceEventId: event.id,
          sourceGenerationAt: candidate.generation,
          eventAt: event.eventAt,
          clickId: candidate.provider === 'META' ? event.metaClickId : event.tiktokClickId,
          attributionEventAt: event.eventAt,
          eventSourceUrl: event.pageUrl,
          nextAttemptAt: new Date(Math.max(Date.now(), event.receivedAt.getTime() + 15_000)),
          ...(candidate.deliveryMode === 'SHADOW'
            ? { status: 'SKIPPED', reasonCode: 'SHADOW_MODE' }
            : {}),
        },
      ],
      skipDuplicates: true,
    });
    enqueued += result.count;
  }
  return { candidates: candidates.length, enqueued };
}
