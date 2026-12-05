import { connectionFor } from '../../ad-connections/ad-connection.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { env } from '../../../config/env.js';
import { classifyAcquisition } from '../../tracking-core/attribution/acquisition.js';

const DAYS = 30;
export async function conversionSignalHealth(storeId: string) {
  const since = new Date(Date.now() - DAYS * 86400_000);
  const [destinations, facts, connections, commercePurchases, funnel, purchases] = await Promise.all([
    prisma.conversionDestination.findMany({
      where: { storeId },
      select: { id: true, provider: true, displayName: true, status: true, configJson: true },
    }),
    prisma.$queryRaw<
      Array<{
        provider: string;
        eventName: string;
        status: string;
        reasonCode: string | null;
        total: bigint;
        lastDelivery: Date | null;
        clickId: bigint;
        browserId: bigint;
        email: bigint;
        phone: bigint;
        externalId: bigint;
        userAgent: bigint;
        ip: bigint;
        measured: bigint;
        contentMeasured: bigint;
        observedContentItems: bigint;
        mappedContentItems: bigint;
        ambiguousContentItems: bigint;
        browserDispatched: bigint;
        browserReasonCode: string | null;
      }>
    >(Prisma.sql`
      SELECT "provider", "eventName", "status", "reasonCode", "browserReasonCode", COUNT(*) AS total, MAX("deliveredAt") AS "lastDelivery",
        COUNT(*) FILTER (WHERE "matchCoverage" IS NOT NULL) AS measured,
        COUNT(*) FILTER (WHERE "matchCoverage"->>'clickId' = 'true') AS "clickId",
        COUNT(*) FILTER (WHERE "matchCoverage"->>'browserId' = 'true') AS "browserId",
        COUNT(*) FILTER (WHERE "matchCoverage"->>'email' = 'true') AS email,
        COUNT(*) FILTER (WHERE "matchCoverage"->>'phone' = 'true') AS phone,
        COUNT(*) FILTER (WHERE "matchCoverage"->>'externalId' = 'true') AS "externalId",
        COUNT(*) FILTER (WHERE "matchCoverage"->>'userAgent' = 'true') AS "userAgent",
        COUNT(*) FILTER (WHERE "matchCoverage"->>'ip' = 'true') AS ip,
        COUNT(*) FILTER (WHERE "contentCoverage" IS NOT NULL) AS "contentMeasured",
        COALESCE(SUM(("contentCoverage"->>'observedItems')::int), 0) AS "observedContentItems",
        COALESCE(SUM(("contentCoverage"->>'mappedItems')::int), 0) AS "mappedContentItems",
        COALESCE(SUM(("contentCoverage"->>'ambiguousItems')::int), 0) AS "ambiguousContentItems",
        COUNT(*) FILTER (WHERE "browserDispatchedAt" IS NOT NULL) AS "browserDispatched"
      FROM "ConversionDelivery" WHERE "storeId" = ${storeId}::uuid AND "isTestDelivery" = FALSE AND "createdAt" >= ${since}
      GROUP BY "provider", "eventName", "status", "reasonCode", "browserReasonCode"
    `),
    prisma.store.findUnique({
      where: { id: storeId },
      select: {
        adConnections: {
          select: { provider: true, status: true, accessTokenExpiresAt: true, scopes: true },
        },
        metaCatalogs: {
          where: { connection: { status: 'ACTIVE' } },
          select: { id: true, name: true },
        },
        tiktokCatalogs: {
          where: { connection: { status: 'ACTIVE' } },
          select: { id: true, name: true },
        },
      },
    }),
    prisma.order.count({
      where: { storeId, isTest: false, cancelledAt: null, shopifyCreatedAt: { gte: since } },
    }),
    prisma.$queryRaw<
      Array<{
        provider: string;
        eventName: string;
        collected: bigint;
        consented: bigint;
        withinDispatchWindow: bigint;
        queued: bigint;
        matchingMeasured: bigint;
        acknowledged: bigint;
        browserReported: bigint;
      }>
    >(Prisma.sql`
      WITH source AS (
        SELECT e.id, e."eventName", e."eventAt", e."adSharingAllowed", e."consentState" FROM "StorefrontEvent" e
        JOIN "ShopifyConnection" c ON c."storeId" = e."storeId" AND c.status = 'ACTIVE' AND e."eventAt" >= c."installedAt"
        WHERE e."storeId" = ${storeId}::uuid AND e."eventAt" >= ${since}
          AND e."eventName" IN ('PAGE_VIEW', 'PRODUCT_VIEW', 'ADD_TO_CART', 'BEGIN_CHECKOUT')
      ), collected AS (
        SELECT "eventName", COUNT(*) AS collected,
          COUNT(*) FILTER (WHERE "adSharingAllowed" AND "consentState" IN ('GRANTED', 'NOT_REQUIRED')) AS consented,
          COUNT(*) FILTER (WHERE "adSharingAllowed" AND "consentState" IN ('GRANTED', 'NOT_REQUIRED') AND "eventAt" >= NOW() - INTERVAL '48 hours') AS "withinDispatchWindow"
        FROM source GROUP BY "eventName"
      ), delivery AS (
        SELECT d.provider::text AS provider, e."eventName", COUNT(DISTINCT e.id) AS queued,
          COUNT(DISTINCT e.id) FILTER (WHERE d."matchCoverage" IS NOT NULL) AS "matchingMeasured",
          COUNT(DISTINCT e.id) FILTER (WHERE d.status = 'DELIVERED') AS acknowledged,
          COUNT(DISTINCT e.id) FILTER (WHERE d."browserDispatchedAt" IS NOT NULL) AS "browserReported"
        FROM source e JOIN "ConversionDelivery" d ON d."isTestDelivery" = FALSE AND d."sourceEventId" = e.id AND d."storeId" = ${storeId}::uuid
        GROUP BY d.provider, e."eventName"
      ) SELECT p.provider, c."eventName", c.collected, c.consented, c."withinDispatchWindow",
        COALESCE(d.queued, 0) AS queued, COALESCE(d."matchingMeasured", 0) AS "matchingMeasured",
        COALESCE(d.acknowledged, 0) AS acknowledged, COALESCE(d."browserReported", 0) AS "browserReported"
      FROM collected c CROSS JOIN (VALUES ('META'), ('TIKTOK'), ('GOOGLE_ADS')) p(provider)
      LEFT JOIN delivery d ON d.provider = p.provider AND d."eventName" = c."eventName"
    `),
    prisma.$queryRaw<Array<{ provider: string; orders: bigint; accepted: bigint; waiting: bigint; failed: bigint; notQueued: bigint }>>(Prisma.sql`
      WITH orders AS (
        SELECT o.id FROM "Order" o JOIN "ShopifyConnection" c ON c."storeId" = o."storeId" AND c.status = 'ACTIVE'
        WHERE o."storeId" = ${storeId}::uuid AND NOT o."isTest" AND o."cancelledAt" IS NULL
          AND COALESCE(o."processedAt", o."shopifyCreatedAt") >= GREATEST(${since}, c."installedAt")
      ), states AS (
        SELECT p.provider, o.id,
          COALESCE(BOOL_OR(d.status = 'DELIVERED'), FALSE) AS accepted,
          COALESCE(BOOL_OR(d.status IN ('PENDING', 'PROCESSING', 'RETRY')), FALSE) AS waiting,
          COUNT(d.id) > 0 AS queued
        FROM orders o CROSS JOIN (VALUES ('META'), ('TIKTOK'), ('GOOGLE_ADS')) p(provider)
        LEFT JOIN "ConversionDelivery" d ON d."sourceOrderId" = o.id AND d."storeId" = ${storeId}::uuid
          AND d.provider::text = p.provider AND NOT d."isTestDelivery" AND d."eventName" = 'PURCHASE'
        GROUP BY p.provider, o.id
      ) SELECT provider, COUNT(*) AS orders,
        COUNT(*) FILTER (WHERE accepted) AS accepted,
        COUNT(*) FILTER (WHERE NOT accepted AND waiting) AS waiting,
        COUNT(*) FILTER (WHERE NOT accepted AND NOT waiting AND queued) AS failed,
        COUNT(*) FILTER (WHERE NOT queued) AS "notQueued"
      FROM states GROUP BY provider
    `),
  ]);
  const metaConnection = connectionFor(connections, 'META');
  const tiktokConnection = connectionFor(connections, 'TIKTOK');
  const googleAdsConnection = connectionFor(connections, 'GOOGLE_ADS');
  const managedMeta = destinations.some(
    (d) =>
      d.provider === 'META' &&
      d.status === 'ACTIVE' &&
      (d.configJson as Record<string, unknown> | null)?.authSource === 'META_CONNECTION',
  );
  return {
    since: since.toISOString(),
    until: new Date().toISOString(),
    methodology:
      'Metrico factual delivery-attempt identifier coverage; not provider match rate or Meta Event Match Quality. Purchases are Shopify truth; platform receipt is not proof of attribution.',
    commercePurchases,
    collectionRetentionDays: env.PIXEL_RAW_EVENT_RETENTION_DAYS,
    enhancedMatchingApproved: env.SHOPIFY_ENHANCED_MATCHING_APPROVED,
    providers: ['META', 'TIKTOK', 'GOOGLE_ADS'].map((provider) => ({
      provider,
      purchases: (() => {
        const row = purchases.find(p => p.provider === provider);
        return { orders: Number(row?.orders ?? 0), accepted: Number(row?.accepted ?? 0),
          waiting: Number(row?.waiting ?? 0), failed: Number(row?.failed ?? 0), notQueued: Number(row?.notQueued ?? 0),
          methodology: 'Non-test, non-cancelled Shopify orders from this installation in the last 30 days. Accepted means at least one destination acknowledged the purchase; it does not establish ad attribution. Not queued includes absent permission, matching, setup or purchases outside the delivery window.' };
      })(),
      catalogs:
        provider === 'META'
          ? (connections?.metaCatalogs ?? [])
          : provider === 'TIKTOK'
            ? (connections?.tiktokCatalogs ?? [])
            : [],
      funnel: funnel
        .filter((f) => f.provider === provider)
        .map((f) => ({
          eventName: f.eventName,
          supported: provider === 'META' || (provider === 'TIKTOK' && f.eventName !== 'PAGE_VIEW'),
          collected: Number(f.collected),
          consented: Number(f.consented),
          withinDispatchWindow: Number(f.withinDispatchWindow),
          queued: Number(f.queued),
          matchingMeasured: Number(f.matchingMeasured),
          acknowledged: Number(f.acknowledged),
          browserReported: Number(f.browserReported),
        })),
      connection:
        provider === 'META'
          ? {
              status: metaConnection?.status ?? 'NOT_CONNECTED',
              credentialSource: managedMeta ? 'META_CONNECTION' : 'EVENTS_MANAGER_DESTINATION',
              ...(managedMeta
                ? {
                    permissionAvailable:
                      metaConnection?.scopes.includes('ads_management') ?? false,
                  }
                : {}),
              tokenExpired: Boolean(
                managedMeta &&
                metaConnection?.accessTokenExpiresAt &&
                metaConnection.accessTokenExpiresAt <= new Date(),
              ),
            }
          : provider === 'TIKTOK'
            ? {
                status: tiktokConnection?.status ?? 'NOT_CONNECTED',
                tokenExpired: Boolean(
                  tiktokConnection?.accessTokenExpiresAt &&
                  tiktokConnection.accessTokenExpiresAt <= new Date(),
                ),
                credentialSource: destinations.some(
                  (d) =>
                    d.provider === 'TIKTOK' &&
                    (d.configJson as Record<string, unknown> | null)?.authSource ===
                      'TIKTOK_CONNECTION',
                )
                  ? 'TIKTOK_CONNECTION'
                  : 'EVENTS_MANAGER_DESTINATION',
                permissionAvailable: env.TIKTOK_EVENTS_API_ENABLED,
              }
            : {
                status: googleAdsConnection?.status ?? 'NOT_CONNECTED',
                permissionAvailable:
                  googleAdsConnection?.scopes.includes(
                    'https://www.googleapis.com/auth/datamanager',
                  ) ?? false,
              },
      destinations: destinations
        .filter((d) => d.provider === provider)
        .map((d) => ({
          id: d.id,
          name: d.displayName,
          active: d.status === 'ACTIVE',
          deliveryMode: (d.configJson as Record<string, unknown> | null)?.deliveryMode ?? 'LIVE',
          enhancedMatching:
            env.SHOPIFY_ENHANCED_MATCHING_APPROVED &&
            (d.configJson as Record<string, unknown> | null)?.enhancedMatching === true,
          funnelEvents: (d.configJson as Record<string, unknown> | null)?.funnelEvents === true,
          browserEvents: (d.configJson as Record<string, unknown> | null)?.browserEvents === true,
          overlapPolicy:
            (d.configJson as Record<string, unknown> | null)?.overlapPolicy ?? 'UNCONFIRMED',
          catalogId: (d.configJson as Record<string, unknown> | null)?.catalogId ?? null,
        })),
      facts: facts
        .filter((f) => f.provider === provider)
        .map((f) => ({
          eventName: f.eventName,
          status: f.status,
          reasonCode: f.reasonCode,
          total: Number(f.total),
          lastDelivery: f.lastDelivery?.toISOString() ?? null,
          content: {
            measured: Number(f.contentMeasured),
            observedItems: Number(f.observedContentItems),
            mappedItems: Number(f.mappedContentItems),
            ambiguousItems: Number(f.ambiguousContentItems),
          },
          browserReported: Number(f.browserDispatched),
          browserReasonCode: f.browserReasonCode,
          coverage: {
            denominator: Number(f.measured),
            clickId: Number(f.clickId),
            browserId: Number(f.browserId),
            email: Number(f.email),
            phone: Number(f.phone),
            externalId: Number(f.externalId),
            userAgent: Number(f.userAgent),
            ip: Number(f.ip),
          },
        })),
    })),
    limitations: [
      'No official Meta EMQ integration',
      'Browser network context is retained briefly with advertising permission; Shopify customer enrichment additionally requires approved fields and verified checkout proof',
      'Native integrations and other tracking apps do not share Metrico event IDs',
      'Funnel counts cover retained current-installation events, not unobserved or consent-denied visits; deletion and shorter raw retention can reduce available history; queue counts are unique events across destinations',
      'Browser reporting means the SDK was invoked, not that the provider received the event; the paired embed supports Meta storefront events only',
      'No claim of causal attribution',
    ],
  };
}
export async function acquisitionAnalytics(storeId: string) {
  const since = new Date(Date.now() - DAYS * 86400_000);
  // Bound report work to the latest 10,000 touch facts. Raw evidence makes older classifications
  // rebuildable without silently rewriting the original provider/source semantics.
  const touches = await prisma.storefrontSessionTouch.findMany({
    where: { session: { storeId }, eventAt: { gte: since } },
    orderBy: [{ eventAt: 'desc' }, { id: 'desc' }],
    take: 10001,
  });
  const groups = new Map<
    string,
    {
      channel: string;
      provider: string | null;
      paid: boolean | null;
      touches: number;
      exactAdTouches: number;
      campaigns: Array<{
        campaignId: string;
        adSetId: string | null;
        adId: string | null;
        touches: number;
      }>;
    }
  >();
  for (const touch of touches.slice(0, 10000)) {
    const c = classifyAcquisition(touch);
    const key = JSON.stringify([c.channel, c.provider, c.paid]);
    const g = groups.get(key) ?? {
      channel: c.channel,
      provider: c.provider,
      paid: c.paid,
      touches: 0,
      exactAdTouches: 0,
      campaigns: [],
    };
    g.touches++;
    if (touch.metaResolutionStatus === 'EXACT') {
      g.exactAdTouches++;
      if (touch.metaCampaignExternalId) {
        const campaign = g.campaigns.find(
          (c) =>
            c.campaignId === touch.metaCampaignExternalId &&
            c.adSetId === touch.metaAdSetExternalId &&
            c.adId === touch.metaAdExternalId,
        );
        if (campaign) campaign.touches++;
        else if (g.campaigns.length < 100)
          g.campaigns.push({
            campaignId: touch.metaCampaignExternalId,
            adSetId: touch.metaAdSetExternalId,
            adId: touch.metaAdExternalId,
            touches: 1,
          });
      }
    }
    groups.set(key, g);
  }
  return {
    since: since.toISOString(),
    classificationVersion: 1,
    truncated: touches.length > 10000,
    sampledTouchLimit: 10000,
    items: [...groups.values()],
    methodology:
      'Observed acquisition touches, not unique customers, provider attribution, or causal impact.',
  };
}
