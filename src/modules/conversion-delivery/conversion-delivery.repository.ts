import { DELIVERY_AGE_MS, DELIVERY_SAFETY_MARGIN_MS } from './delivery-policy.js';
import { loadRoutingSummaries, routingKey, type RoutingInput } from './source-routing.js';
import { ConversionProviderError } from './providers/conversion-provider.error.js';
import { acquireDispatch, recordProviderOutcome } from './dispatch-control.js';
import type {
  AdvertisingProvider,
  ConversionDeliveryStatus,
  Prisma,
} from '../../generated/prisma/client.js';
import { Prisma as PrismaSql } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import type { ConfigureDestinationInput, PurchaseCandidate } from './conversion-delivery.types.js';

const PUBLIC_DESTINATION_SELECT = {
  id: true,
  storeId: true,
  provider: true,
  externalId: true,
  displayName: true,
  configJson: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ConversionDestinationSelect;

export class ConversionDeliveryRepository {
  constructor(private readonly makeOnly = false) {}
  acquireDispatch(storeId: string, provider: AdvertisingProvider) {
    return acquireDispatch(storeId, provider);
  }
  recordProviderOutcome(provider: AdvertisingProvider, failed: boolean) {
    return recordProviderOutcome(provider, failed);
  }
  pauseForDispatch(id: string, nextAttemptAt: Date, reasonCode: string) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: {
        status: 'RETRY',
        processingStartedAt: null,
        nextAttemptAt,
        reasonCode,
        lastError: 'Delivery is temporarily paused',
      },
    });
  }
  expirePending(now: Date) {
    return prisma.conversionDelivery.updateMany({
      where: {
        status: { in: ['PENDING', 'RETRY'] },
        eventAt: {
          lte: new Date(now.getTime() - DELIVERY_AGE_MS.META + DELIVERY_SAFETY_MARGIN_MS),
        },
      },
      data: {
        status: 'DEAD',
        reasonCode: 'EVENT_EXPIRED',
        processingStartedAt: null,
        lastError: 'Delivery retention expired',
      },
    });
  }
  listDestinations(storeId: string) {
    return prisma.conversionDestination.findMany({
      where: { storeId },
      orderBy: [{ provider: 'asc' }, { createdAt: 'asc' }],
      select: PUBLIC_DESTINATION_SELECT,
    });
  }

  getDestination(storeId: string, destinationId: string) {
    return prisma.conversionDestination.findFirst({
      where: { id: destinationId, storeId },
      select: PUBLIC_DESTINATION_SELECT,
    });
  }

  findDestinationWithSecret(storeId: string, destinationId: string) {
    return prisma.conversionDestination.findFirst({
      where: { id: destinationId, storeId },
    });
  }

  async upsertDestination(
    storeId: string,
    input: ConfigureDestinationInput,
    accessTokenCiphertext: string | null | undefined,
  ) {
    const existing = await prisma.conversionDestination.findUnique({
      where: {
        storeId_provider_externalId: {
          storeId,
          provider: input.provider,
          externalId: input.externalId,
        },
      },
      select: { id: true, configJson: true },
    });

    const previous = existing?.configJson as Record<string, unknown> | null;
    const signalSettings = Object.fromEntries(
      [
        'enhancedMatching',
        'funnelEvents',
        'browserEvents',
        'overlapPolicy',
        'catalogId',
        'deliveryMode',
      ]
        .filter((key) => previous?.[key] !== undefined)
        .map((key) => [key, previous![key]]),
    );
    const data = {
      displayName: input.displayName ?? null,
      configJson: { ...signalSettings, ...input.config } as Prisma.InputJsonValue,
      status: 'ACTIVE' as const,
      ...(input.config.authSource === 'META_CONNECTION' ||
      input.config.authSource === 'GOOGLE_ADS_CONNECTION' ||
      input.config.authSource === 'TIKTOK_CONNECTION'
        ? { accessTokenCiphertext: null }
        : accessTokenCiphertext !== undefined
          ? { accessTokenCiphertext }
          : {}),
    };

    if (existing) {
      return prisma.conversionDestination.update({
        where: { id: existing.id },
        data,
        select: PUBLIC_DESTINATION_SELECT,
      });
    }

    return prisma.conversionDestination.create({
      data: {
        storeId,
        provider: input.provider,
        externalId: input.externalId,
        ...data,
        configJson: {
          ...(data.configJson as Record<string, Prisma.InputJsonValue>),
          deliveryMode: input.config.deliveryMode ?? 'SHADOW',
        },
        accessTokenCiphertext: accessTokenCiphertext ?? null,
      },
      select: PUBLIC_DESTINATION_SELECT,
    });
  }

  disableDestination(storeId: string, destinationId: string) {
    return prisma.conversionDestination.updateMany({
      where: { id: destinationId, storeId },
      data: { status: 'DISABLED' },
    });
  }

  activeDestinations() {
    return prisma.conversionDestination.findMany({
      where: {
        status: 'ACTIVE',
        ...(this.makeOnly
          ? { provider: 'META', configJson: { path: ['authSource'], equals: 'MAKE_CONNECTION' } }
          : {}),
      },
      orderBy: [{ storeId: 'asc' }, { provider: 'asc' }],
    });
  }

  async findPurchaseCandidates(
    limit: number,
    sourceOrderId?: string,
    testOrder = false,
    scopeStoreId?: string,
    afterOrderId?: string,
  ): Promise<PurchaseCandidate[]> {
    const candidates = await prisma.$queryRaw<PurchaseCandidate[]>(PrismaSql.sql`
      SELECT DISTINCT ON (o."id")
        identity_event."id" AS "sourceEventId",
        conn."installedAt" AS "sourceGenerationAt",
        (identity_event."browserMatchCiphertext" IS NOT NULL AND identity_event."browserMatchExpiresAt" > NOW()) AS "browserMatchAvailable",
        o."id" AS "orderId",
        o."storeId" AS "storeId",
        o."shopifyOrderId" AS "shopifyOrderId",
        o."purchaseFacts" AS "purchaseFacts", o."sourceName" AS "sourceName", o."isB2B" AS "isB2B", CASE WHEN o."matchEvidenceExpiresAt" > NOW() THEN o."journeyTouches" ELSE NULL END AS "journeyTouches",
        COALESCE((o."purchaseFacts"->>'eventAt')::timestamptz, o."processedAt", o."shopifyCreatedAt") AS "eventAt",
        COALESCE(o."purchaseFacts"->>'value', o."currentTotalAmount"::text) AS "value",
        COALESCE(o."purchaseFacts"->>'currencyCode', o."currencyCode") AS "currencyCode",
        COALESCE(identity_event."pageUrl", s."landingPageUrl", st."primaryDomainUrl", 'https://' || st."myshopifyDomain" || '/') AS "eventSourceUrl",
        meta_event."metaClickId" AS "metaClickId",
        meta_event."eventAt" AS "metaClickEventAt",
        google_event."googleClickId" AS "googleClickId",
        google_event."googleClickIdKind" AS "googleClickIdKind",
        google_event."eventAt" AS "googleClickEventAt",
        tiktok_event."tiktokClickId" AS "tiktokClickId",
        tiktok_event."eventAt" AS "tiktokClickEventAt"
      FROM "Order" o
      JOIN "Store" st ON st."id" = o."storeId"
      JOIN "ShopifyConnection" conn ON conn."storeId" = o."storeId" AND conn."status" = 'ACTIVE'
      LEFT JOIN "StorefrontSession" s
        ON s."orderId" = o."id" AND s."storeId" = o."storeId"
       AND s."orderLinkStatus" = 'LINKED'
      JOIN LATERAL (
        SELECT e."id", e."sessionId", e."anonymousVisitorId", e."pageUrl", e."browserMatchCiphertext", e."browserMatchExpiresAt"
        FROM "StorefrontEvent" e WHERE e."storeId" = o."storeId" AND (
            (o."checkoutTokenHash" IS NOT NULL AND e."checkoutTokenHash" = o."checkoutTokenHash")
            OR e.id = o."recoveryEventId"
            OR (s."id" IS NOT NULL AND e."sessionId" = s."browserSessionId")
          ) AND e."retentionExpiresAt" > NOW()
          AND e."eventAt" >= conn."installedAt" AND e."eventAt" <= COALESCE(o."processedAt", o."shopifyCreatedAt") + INTERVAL '10 minutes'
          AND e."adSharingAllowed" = TRUE AND e."consentState" IN ('GRANTED', 'NOT_REQUIRED')
          AND NOT EXISTS (SELECT 1 FROM "StorefrontConsentWithdrawal" w WHERE w."storeId" = e."storeId" AND e."eventAt" <= w."revokedBefore" AND (w."scopeKey" = 'session:' || e."sessionId" OR w."scopeKey" = 'visitor:' || e."anonymousVisitorId"))
        ORDER BY (e."checkoutTokenHash" = o."checkoutTokenHash") DESC NULLS LAST, (e."shopifyOrderExternalId" = o."shopifyOrderId" AND e."shopifyCheckoutToken" IS NOT NULL) DESC NULLS LAST, e."eventAt" DESC, e."receivedAt" DESC LIMIT 1
      ) identity_event ON TRUE
      LEFT JOIN LATERAL (
        SELECT e."metaClickId", e."eventAt"
        FROM "StorefrontEvent" e
        WHERE e."storeId" = o."storeId"
          AND (e."sessionId" = identity_event."sessionId" OR (identity_event."anonymousVisitorId" IS NOT NULL AND e."anonymousVisitorId" = identity_event."anonymousVisitorId"))
          AND e."eventAt" >= conn."installedAt"
          AND e."eventAt" >= COALESCE(o."processedAt", o."shopifyCreatedAt") - INTERVAL '30 days' 
          AND e."metaClickId" IS NOT NULL
          AND e."consentState" IN ('GRANTED', 'NOT_REQUIRED')
          AND e."adSharingAllowed" = TRUE
          AND e."eventAt" <= COALESCE(o."processedAt", o."shopifyCreatedAt")
          AND NOT EXISTS (
            SELECT 1 FROM "StorefrontConsentWithdrawal" w
            WHERE w."storeId" = e."storeId" AND e."eventAt" <= w."revokedBefore"
              AND (w."scopeKey" = 'session:' || e."sessionId" OR
                w."scopeKey" = 'visitor:' || e."anonymousVisitorId")
          )
        ORDER BY e."eventAt" DESC, e."receivedAt" DESC
        LIMIT 1
      ) meta_event ON TRUE
      LEFT JOIN LATERAL (
        SELECT COALESCE(e."googleClickId", e."googleBraidedClickId", e."googleWebBraidedClickId") AS "googleClickId", CASE WHEN e."googleClickId" IS NOT NULL THEN 'gclid' WHEN e."googleBraidedClickId" IS NOT NULL THEN 'gbraid' ELSE 'wbraid' END AS "googleClickIdKind", e."eventAt"
        FROM "StorefrontEvent" e
        WHERE e."storeId" = o."storeId"
          AND (e."sessionId" = identity_event."sessionId" OR (identity_event."anonymousVisitorId" IS NOT NULL AND e."anonymousVisitorId" = identity_event."anonymousVisitorId"))
          AND e."eventAt" >= conn."installedAt"
          AND e."eventAt" >= COALESCE(o."processedAt", o."shopifyCreatedAt") - INTERVAL '30 days' 
          AND (e."googleClickId" IS NOT NULL OR e."googleBraidedClickId" IS NOT NULL OR e."googleWebBraidedClickId" IS NOT NULL)
          AND e."consentState" IN ('GRANTED', 'NOT_REQUIRED')
          AND e."adSharingAllowed" = TRUE
          AND e."eventAt" <= COALESCE(o."processedAt", o."shopifyCreatedAt")
          AND NOT EXISTS (
            SELECT 1 FROM "StorefrontConsentWithdrawal" w
            WHERE w."storeId" = e."storeId" AND e."eventAt" <= w."revokedBefore"
              AND (w."scopeKey" = 'session:' || e."sessionId" OR
                w."scopeKey" = 'visitor:' || e."anonymousVisitorId")
          )
        ORDER BY e."eventAt" DESC, e."receivedAt" DESC
        LIMIT 1
      ) google_event ON TRUE
      LEFT JOIN LATERAL (
        SELECT e."tiktokClickId", e."eventAt"
        FROM "StorefrontEvent" e
        WHERE e."storeId" = o."storeId"
          AND (e."sessionId" = identity_event."sessionId" OR (identity_event."anonymousVisitorId" IS NOT NULL AND e."anonymousVisitorId" = identity_event."anonymousVisitorId"))
          AND e."eventAt" >= conn."installedAt"
          AND e."eventAt" >= COALESCE(o."processedAt", o."shopifyCreatedAt") - INTERVAL '30 days' 
          AND e."tiktokClickId" IS NOT NULL
          AND e."consentState" IN ('GRANTED', 'NOT_REQUIRED')
          AND e."adSharingAllowed" = TRUE
          AND e."eventAt" <= COALESCE(o."processedAt", o."shopifyCreatedAt")
          AND NOT EXISTS (
            SELECT 1 FROM "StorefrontConsentWithdrawal" w
            WHERE w."storeId" = e."storeId" AND e."eventAt" <= w."revokedBefore"
              AND (w."scopeKey" = 'session:' || e."sessionId" OR
                w."scopeKey" = 'visitor:' || e."anonymousVisitorId")
          )
        ORDER BY e."eventAt" DESC, e."receivedAt" DESC
        LIMIT 1
      ) tiktok_event ON TRUE
      WHERE o."isTest" = ${testOrder}
        ${afterOrderId ? PrismaSql.sql`AND o."id" > ${afterOrderId}::uuid` : PrismaSql.empty}
        ${scopeStoreId ? PrismaSql.sql`AND o."storeId" = ${scopeStoreId}::uuid` : PrismaSql.empty}
        ${sourceOrderId ? PrismaSql.sql`AND o."id" = ${sourceOrderId}::uuid` : PrismaSql.empty}
        AND (
          SELECT latest."adSharingAllowed" FROM "StorefrontEvent" latest
          WHERE latest."storeId" = o."storeId"
            AND (latest."id" = identity_event."id" OR latest."sessionId" = identity_event."sessionId" OR
              (identity_event."anonymousVisitorId" IS NOT NULL AND latest."anonymousVisitorId" = identity_event."anonymousVisitorId"))
          ORDER BY latest."eventAt" DESC, latest."receivedAt" DESC, latest."id" DESC LIMIT 1
        ) = TRUE
        AND o."cancelledAt" IS NULL
        AND COALESCE(o."processedAt", o."shopifyCreatedAt") >= conn."installedAt"
        AND o."currentTotalAmount" IS NOT NULL
        AND COALESCE(o."processedAt", o."shopifyCreatedAt") >= NOW() - INTERVAL '30 days'
        ${
          sourceOrderId
            ? PrismaSql.empty
            : PrismaSql.sql`AND EXISTS (
          SELECT 1 FROM "ConversionDestination" dest WHERE dest."storeId" = o."storeId" AND dest."status" = 'ACTIVE'
            AND NOT EXISTS (SELECT 1 FROM "ConversionDelivery" d WHERE d."destinationId" = dest."id" AND d."sourceOrderId" = o."id" AND d."eventName" = 'PURCHASE'
              AND NOT (d."status" = 'SKIPPED' AND d."reasonCode" = 'PURCHASE_FACTS_UNAVAILABLE'))
        )`
        }
      ORDER BY o."id", s."endedAt" DESC, s."id" DESC
      LIMIT ${limit}
    `);
    const inputs = candidates
      .filter((c) => c.sourceEventId && c.sourceGenerationAt)
      .map((c) => ({
        storeId: c.storeId,
        sourceEventId: c.sourceEventId!,
        eventAt: c.eventAt,
        sourceGenerationAt: c.sourceGenerationAt!,
        journeyTouches: c.journeyTouches ?? [],
      }));
    const routing = await loadRoutingSummaries(inputs);
    return candidates.map((c) => ({
      ...c,
      routing:
        c.sourceEventId && c.sourceGenerationAt
          ? routing.get(routingKey(c as RoutingInput))
          : undefined,
    }));
  }

  async hasAdvertisingConsent(claim: {
    id?: string;
    sourceOrderId: string | null;
    sourceEventId?: string | null;
    sourceGenerationAt?: Date | null;
    isTestDelivery?: boolean;
    storeId: string;
    provider: AdvertisingProvider;
    clickId: string | null;
    destinationId?: string;
    clickIdKind?: string | null;
    matchingIntent?: boolean;
    reportConnectionFailure?: boolean;
    eventName?: string;
    match?: unknown;
  }) {
    if (claim.sourceEventId) {
      const source = await prisma.storefrontEvent.findFirst({
        where: { id: claim.sourceEventId, storeId: claim.storeId },
        select: {
          sessionId: true,
          anonymousVisitorId: true,
          eventAt: true,
          adSharingAllowed: true,
          consentState: true,
          checkoutTokenHash: true,
          retentionExpiresAt: true,
        },
      });
      if (
        !source ||
        !source.adSharingAllowed ||
        !['GRANTED', 'NOT_REQUIRED'].includes(source.consentState) ||
        source.retentionExpiresAt <= new Date()
      )
        return false;
      const [connection, revoked, latest, order, destination] = await Promise.all([
        prisma.shopifyConnection.findUnique({
          where: { storeId: claim.storeId },
          select: { status: true, installedAt: true, scopes: true },
        }),
        prisma.storefrontConsentWithdrawal.findFirst({
          where: {
            storeId: claim.storeId,
            revokedBefore: { gte: source.eventAt },
            scopeKey: {
              in: [
                source.sessionId ? `session:${source.sessionId}` : '',
                source.anonymousVisitorId ? `visitor:${source.anonymousVisitorId}` : '',
              ].filter(Boolean),
            },
          },
          select: { storeId: true },
        }),
        prisma.storefrontEvent.findFirst({
          where: {
            storeId: claim.storeId,
            OR: [
              { id: claim.sourceEventId },
              ...(source.sessionId ? [{ sessionId: source.sessionId }] : []),
              ...(source.anonymousVisitorId
                ? [{ anonymousVisitorId: source.anonymousVisitorId }]
                : []),
            ],
          },
          orderBy: [{ eventAt: 'desc' }, { receivedAt: 'desc' }, { id: 'desc' }],
          select: { adSharingAllowed: true },
        }),
        claim.sourceOrderId
          ? prisma.order.findFirst({
              where: {
                id: claim.sourceOrderId,
                storeId: claim.storeId,
                isTest: claim.isTestDelivery === true,
              },
              select: {
                id: true,
                checkoutTokenHash: true,
                shopifyOrderId: true,
                recoveryEventId: true,
                sourceName: true,
                isB2B: true,
                cancelledAt: true,
              },
            })
          : Promise.resolve(null),
        claim.destinationId
          ? prisma.conversionDestination.findFirst({
              where: {
                id: claim.destinationId,
                storeId: claim.storeId,
                provider: claim.provider,
                status: 'ACTIVE',
              },
              select: { id: true, configJson: true },
            })
          : Promise.resolve(null),
      ]);
      if (!destination && claim.destinationId) return false;
      const config = destination?.configJson as Record<string, unknown> | null;
      if (!claim.isTestDelivery && config?.deliveryMode && config.deliveryMode !== 'LIVE')
        throw new ConversionProviderError(
          'Sharing is paused for this destination',
          true,
          'CONVERSION_SHARING_PAUSED',
        );
      if (claim.eventName && claim.eventName !== 'PURCHASE' && config?.funnelEvents !== true)
        return false;
      const match = claim.match as
        | {
            meta?: unknown;
            tiktok?: unknown;
            google?: unknown;
            clientIp?: string;
            clientIpSource?: string;
          }
        | undefined;
      if (
        (claim.matchingIntent ||
          match?.meta ||
          match?.tiktok ||
          match?.google ||
          (match?.clientIp && match.clientIpSource !== 'COLLECTOR')) &&
        config?.enhancedMatching !== true
      )
        return false;
      if (order?.cancelledAt) {
        if (claim.reportConnectionFailure)
          throw new ConversionProviderError(
            'Shopify order was cancelled before dispatch',
            false,
            'ORDER_CANCELLED',
          );
        return false;
      }
      const privacyPermitted = Boolean(
        connection?.status === 'ACTIVE' &&
        connection.scopes.includes('read_customer_events') &&
        claim.sourceGenerationAt &&
        connection.installedAt.getTime() === claim.sourceGenerationAt.getTime() &&
        source.eventAt >= connection.installedAt &&
        !revoked &&
        latest?.adSharingAllowed &&
        (!claim.sourceOrderId || order) &&
        destination,
      );
      if (!privacyPermitted) return false;
      if (claim.sourceOrderId && order) {
        if (order.sourceName !== 'web' || order.isB2B) return false;
        const canonical =
          order.recoveryEventId === claim.sourceEventId ||
          (source.checkoutTokenHash &&
            order.checkoutTokenHash &&
            source.checkoutTokenHash === order.checkoutTokenHash);
        if (!canonical) {
          const linked = source.sessionId
            ? await prisma.storefrontSession.findFirst({
                where: {
                  storeId: claim.storeId,
                  orderId: claim.sourceOrderId,
                  browserSessionId: source.sessionId,
                  orderLinkStatus: 'LINKED',
                },
                select: { id: true },
              })
            : null;
          if (!linked) return false;
        }
      }
      if (!claim.isTestDelivery && claim.sourceGenerationAt) {
        const at = claim.sourceOrderId
          ? await prisma.order.findFirst({
              where: { id: claim.sourceOrderId, storeId: claim.storeId },
              select: {
                processedAt: true,
                shopifyCreatedAt: true,
                journeyTouches: true,
                matchEvidenceExpiresAt: true,
              },
            })
          : null;
        const input = {
          storeId: claim.storeId,
          sourceEventId: claim.sourceEventId,
          sourceGenerationAt: claim.sourceGenerationAt,
          eventAt: at?.processedAt ?? at?.shopifyCreatedAt ?? source.eventAt,
          journeyTouches:
            at?.matchEvidenceExpiresAt &&
            at.matchEvidenceExpiresAt > new Date() &&
            Array.isArray(at.journeyTouches)
              ? (at.journeyTouches as unknown as RoutingInput['journeyTouches'])
              : [],
        };
        const routes = await loadRoutingSummaries([input]);
        if (!routes.get(routingKey(input))?.eligibleProviders.includes(claim.provider)) {
          if (claim.reportConnectionFailure)
            throw new ConversionProviderError(
              'No retained eligible paid touch routes this event to this channel',
              false,
              'SOURCE_ROUTE_BLOCKED',
            );
          return false;
        }
      }
      const unavailable = () => {
        if (claim.reportConnectionFailure)
          throw new ConversionProviderError(
            'Reconnect the advertising channel or restore destination account access',
            true,
            'CONVERSION_CONNECTION_REAUTH_REQUIRED',
          );
        return false;
      };
      const providerConnection =
        claim.provider === 'META'
          ? await prisma.metaConnection.findUnique({
              where: { storeId: claim.storeId },
              select: { status: true, scopes: true, selectedAdAccountIds: true },
            })
          : claim.provider === 'TIKTOK'
            ? await prisma.tikTokConnection.findUnique({
                where: { storeId: claim.storeId },
                select: { status: true, selectedAdvertiserIds: true },
              })
            : await prisma.googleAdsConnection.findUnique({
                where: { storeId: claim.storeId },
                select: { status: true, scopes: true, selectedCustomerIds: true },
              });
      if (claim.provider === 'META' && config?.authSource === 'MAKE_CONNECTION') {
        const make = await prisma.makeMetaConnection.findUnique({
          where: { storeId: claim.storeId },
          select: {
            apiTokenCiphertext: true,
            verifiedAt: true,
            capiTestedAt: true,
            capiEnabled: true,
            accountId: true,
            pixelId: true,
          },
        });
        const dest = await prisma.conversionDestination.findFirst({
          where: { id: claim.destinationId, storeId: claim.storeId, provider: 'META' },
          select: { externalId: true },
        });
        if (
          !make?.apiTokenCiphertext ||
          !make.verifiedAt ||
          !make.capiTestedAt ||
          !make.capiEnabled ||
          make.accountId !== config.adAccountId ||
          make.pixelId !== dest?.externalId
        )
          return unavailable();
      }
      // A manually configured Meta dataset uses its own token, independently of an old OAuth login.
      if (
        providerConnection &&
        providerConnection.status !== 'ACTIVE' &&
        (claim.provider !== 'META' || config?.authSource === 'META_CONNECTION')
      )
        return unavailable();
      if (
        claim.provider === 'META' &&
        config?.authSource === 'META_CONNECTION' &&
        (!providerConnection ||
          !('scopes' in providerConnection) ||
          !Array.isArray(providerConnection.scopes) ||
          !providerConnection.scopes.includes('ads_management') ||
          !('selectedAdAccountIds' in providerConnection) ||
          !Array.isArray(providerConnection.selectedAdAccountIds) ||
          !providerConnection.selectedAdAccountIds.includes(String(config.adAccountId)))
      )
        return unavailable();
      if (
        claim.provider === 'GOOGLE_ADS' &&
        (!providerConnection ||
          !('scopes' in providerConnection) ||
          !Array.isArray(providerConnection.scopes) ||
          !providerConnection.scopes.includes('https://www.googleapis.com/auth/datamanager') ||
          !('selectedCustomerIds' in providerConnection) ||
          !Array.isArray(providerConnection.selectedCustomerIds) ||
          !providerConnection.selectedCustomerIds.includes(String(config?.customerId)))
      )
        return unavailable();
      if (
        claim.provider === 'TIKTOK' &&
        config?.authSource === 'TIKTOK_CONNECTION' &&
        (!providerConnection ||
          !('selectedAdvertiserIds' in providerConnection) ||
          !Array.isArray(providerConnection.selectedAdvertiserIds) ||
          !providerConnection.selectedAdvertiserIds.includes(String(config.advertiserId)))
      )
        return unavailable();
      if (claim.clickId && claim.sourceOrderId) {
        const candidates = await this.findPurchaseCandidates(
          1,
          claim.sourceOrderId,
          claim.isTestDelivery === true,
          claim.storeId,
        );
        if (
          !candidates.some(
            (candidate) =>
              candidate.storeId === claim.storeId &&
              (claim.provider === 'META'
                ? candidate.metaClickId
                : claim.provider === 'TIKTOK'
                  ? candidate.tiktokClickId
                  : candidate.googleClickId) === claim.clickId &&
              (claim.provider !== 'GOOGLE_ADS' ||
                !claim.clickIdKind ||
                candidate.googleClickIdKind === claim.clickIdKind),
          )
        )
          return false;
      }
      return true;
    }
    // Existing Purchase records retain their narrower exact-click consent check.
    if (!claim.clickId || !claim.sourceOrderId) return false;
    const candidates = await this.findPurchaseCandidates(
      1,
      claim.sourceOrderId,
      claim.isTestDelivery === true,
      claim.storeId,
    );
    return candidates.some(
      (candidate) =>
        candidate.storeId === claim.storeId &&
        (claim.isTestDelivery || candidate.routing?.eligibleProviders.includes(claim.provider)) &&
        (claim.provider === 'META'
          ? candidate.metaClickId
          : claim.provider === 'TIKTOK'
            ? candidate.tiktokClickId
            : candidate.googleClickId) === claim.clickId,
    );
  }

  async discardForConsent(id: string) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: {
        status: 'DEAD',
        processingStartedAt: null,
        reasonCode: 'CONSENT_BLOCKED',
        testCodeCiphertext: null,
        matchCoverage: PrismaSql.DbNull,
        routingEvidence: PrismaSql.DbNull,
        lastError: 'Advertising consent or source attribution is no longer available',
        clickId: null,
        attributionEventAt: null,
        eventSourceUrl: null,
      },
    });
  }

  async enqueue(input: {
    storeId: string;
    destinationId: string;
    provider: AdvertisingProvider;
    eventKey: string;
    sourceOrderId: string;
    sourceEventId?: string | null;
    sourceGenerationAt?: Date | null;
    shopifyOrderId: string;
    eventAt: Date;
    value: string;
    currencyCode: string;
    clickId: string | null;
    clickIdKind?: string | null;
    attributionEventAt: Date | null;
    eventSourceUrl: string | null;
    isTestDelivery?: boolean;
    testCodeCiphertext?: string | null;
    testExpiresAt?: Date | null;
    routingEvidence?: PrismaSql.InputJsonValue;
    purchaseFacts?: PrismaSql.InputJsonValue;
    skipReason?: string | null;
  }) {
    const { skipReason, ...facts } = input;
    const result = await prisma.conversionDelivery.createMany({
      data: [
        {
          ...facts,
          eventName: 'PURCHASE',
          nextAttemptAt: new Date(Date.now() + 15_000),
          ...(skipReason ? { status: 'SKIPPED', reasonCode: skipReason } : {}),
        },
      ],
      skipDuplicates: true,
    });
    if (result.count > 0) return { created: true };
    if (!input.isTestDelivery) {
      // A pre-upgrade order can await canonical reconciliation. No purchase was sent;
      // promote only that specific exclusion after facts become available, never a terminal send.
      if (input.purchaseFacts && (!skipReason || skipReason === 'SHADOW_MODE')) {
        const ready = await prisma.conversionDelivery.updateMany({
          where: {
            storeId: input.storeId,
            destinationId: input.destinationId,
            sourceOrderId: input.sourceOrderId,
            eventName: 'PURCHASE',
            isTestDelivery: false,
            status: 'SKIPPED',
            reasonCode: 'PURCHASE_FACTS_UNAVAILABLE',
            attempts: 0,
            providerRequestId: null,
            deliveredAt: null,
          },
          data: {
            ...facts,
            status: skipReason ? 'SKIPPED' : 'PENDING',
            reasonCode: skipReason ?? null,
            nextAttemptAt: new Date(Date.now() + 15_000),
          },
        });
        return { created: ready.count > 0 };
      }
      return { created: false };
    }

    // The live uniqueness constraint also covers development-store test orders.
    // Re-arm ONLY a terminal, explicitly isolated test; never mutate a live delivery,
    // or race with a test that is already queued/being processed.
    const existing = await prisma.conversionDelivery.findUnique({
      where: {
        destinationId_sourceOrderId_eventName: {
          destinationId: input.destinationId,
          sourceOrderId: input.sourceOrderId,
          eventName: 'PURCHASE',
        },
      },
      select: { id: true, storeId: true, provider: true, isTestDelivery: true, status: true },
    });
    if (
      !existing ||
      existing.storeId !== input.storeId ||
      existing.provider !== input.provider ||
      !existing.isTestDelivery
    )
      return { created: false };
    const rearmed = await prisma.conversionDelivery.updateMany({
      where: {
        id: existing.id,
        storeId: input.storeId,
        destinationId: input.destinationId,
        isTestDelivery: true,
        status: { in: ['DEAD', 'SKIPPED', 'DELIVERED'] },
      },
      data: {
        ...facts,
        eventName: 'PURCHASE',
        status: 'PENDING',
        nextAttemptAt: new Date(Date.now() + 15_000),
        attempts: 0,
        createdAt: new Date(),
        processingStartedAt: null,
        providerRequestId: null,
        deliveredAt: null,
        reasonCode: null,
        lastError: null,
        matchCoverage: PrismaSql.DbNull,
        contentCoverage: PrismaSql.DbNull,
        browserDispatchedAt: null,
        browserReasonCode: null,
      },
    });
    return { created: rearmed.count > 0 };
  }

  async linkCustomerIdentity(claim: {
    storeId: string;
    sourceOrderId: string | null;
    customerIdentityKey?: string;
    sourceGenerationAt: Date | null;
    sourceEventId?: string | null;
    provider: AdvertisingProvider;
    clickId: string | null;
    destinationId: string;
  }) {
    if (!claim.sourceOrderId || !claim.customerIdentityKey || !claim.sourceGenerationAt) return;
    if (!(await this.hasAdvertisingConsent(claim))) return;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "storeId" FROM "ShopifyConnection" WHERE "storeId" = ${claim.storeId}::uuid FOR UPDATE`;
      await tx.$executeRaw`INSERT INTO "StorefrontCustomerLink" ("sourceOrderId", "storeId", "customerKey", "expiresAt")
        SELECT o."id", o."storeId", ${claim.customerIdentityKey}, NOW() + INTERVAL '90 days'
        FROM "Order" o JOIN "ShopifyConnection" c ON c."storeId" = o."storeId"
        JOIN "StorefrontEvent" e ON e."id" = ${claim.sourceEventId ?? null}::uuid AND e."storeId" = o."storeId"
        JOIN "ConversionDestination" dest ON dest."id" = ${claim.destinationId}::uuid AND dest."storeId" = o."storeId" AND dest."provider"::text = ${claim.provider}
        WHERE o."id" = ${claim.sourceOrderId}::uuid AND o."storeId" = ${claim.storeId}::uuid
          AND c."status" = 'ACTIVE' AND c."installedAt" = ${claim.sourceGenerationAt}
          AND dest."status" = 'ACTIVE' AND dest."configJson"->>'enhancedMatching' = 'true'
          AND e."adSharingAllowed" = TRUE AND e."eventAt" >= c."installedAt"
          AND NOT EXISTS (SELECT 1 FROM "StorefrontConsentWithdrawal" w WHERE w."storeId" = e."storeId" AND w."revokedBefore" >= e."eventAt" AND (w."scopeKey" = 'visitor:' || e."anonymousVisitorId" OR w."scopeKey" = 'session:' || e."sessionId"))
        ON CONFLICT ("sourceOrderId") DO NOTHING`;
    });
  }
  pauseForMatching(id: string, nextAttemptAt: Date) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: {
        status: 'RETRY',
        processingStartedAt: null,
        nextAttemptAt,
        reasonCode: 'WAITING_FOR_MATCH',
        lastError: 'Waiting briefly for permitted matching information',
      },
    });
  }
  recordCoverage(id: string, coverage: Record<string, boolean>, reasonCode: string | null = null) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: { matchCoverage: coverage, reasonCode },
    });
  }
  pauseForConnection(id: string, nextAttemptAt: Date) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: {
        status: 'RETRY',
        processingStartedAt: null,
        nextAttemptAt,
        reasonCode: 'CONNECTION_REAUTH_REQUIRED',
        lastError: 'Reconnect the advertising channel to resume delivery',
      },
    });
  }

  async recoverStaleClaims(cutoff: Date) {
    await prisma.conversionDelivery.updateMany({
      where: {
        isTestDelivery: true,
        testExpiresAt: { lte: new Date() },
        testCodeCiphertext: { not: null },
      },
      data: { testCodeCiphertext: null },
    });
    return prisma.conversionDelivery.updateMany({
      where: { status: 'PROCESSING', processingStartedAt: { lt: cutoff } },
      data: {
        status: 'RETRY',
        processingStartedAt: null,
        nextAttemptAt: new Date(),
        lastError: 'Recovered stale conversion-delivery claim',
      },
    });
  }

  async claimDue(limit: number, now: Date) {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>(PrismaSql.sql`
        SELECT d."id"
        FROM "ConversionDelivery" d
        JOIN "ConversionDestination" dest ON dest."id" = d."destinationId"
        JOIN "StoreSubscription" sub ON sub."storeId" = d."storeId"
        WHERE d."status" IN ('PENDING', 'RETRY')
          AND d."nextAttemptAt" <= ${now}
          AND dest."status" = 'ACTIVE'
          ${this.makeOnly ? PrismaSql.sql`AND dest."provider"='META' AND dest."configJson"->>'authSource'='MAKE_CONNECTION'` : PrismaSql.empty}
          AND (d."isTestDelivery" = TRUE OR COALESCE(dest."configJson"->>'deliveryMode', 'LIVE') = 'LIVE')
          AND sub."status" IN ('TRIALING', 'ACTIVE')
          AND (sub."status" = 'ACTIVE' OR (sub."provider" = 'INTERNAL' AND sub."trialEndsAt" > ${now}))
          AND (
            (sub."trialEndsAt" > ${now} AND (
              (sub."provider" = 'INTERNAL' AND sub."status" = 'TRIALING')
              OR (sub."provider" = 'SHOPIFY' AND sub."status" = 'ACTIVE')
            ))
            OR sub."selectedPlan" = 'PRO'
            OR (
              sub."selectedPlan" = 'ESSENTIALS'
              AND sub."essentialsAdProvider" IS NOT NULL
              AND sub."essentialsAdProvider"::text = d."provider"::text
            )
          )
        ORDER BY d."nextAttemptAt" ASC, d."createdAt" ASC, d."id" ASC
        LIMIT ${limit}
        FOR UPDATE OF d SKIP LOCKED
      `);
      if (rows.length === 0) return [];
      const ids = rows.map((row) => row.id);
      await tx.conversionDelivery.updateMany({
        where: { id: { in: ids } },
        data: { status: 'PROCESSING', processingStartedAt: now },
      });
      return tx.conversionDelivery.findMany({
        where: { id: { in: ids } },
        include: { destination: true },
        orderBy: { createdAt: 'asc' },
      });
    });
  }

  markValidated(id: string, providerRequestId: string | null, warningCount: number) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: {
        status: 'SKIPPED',
        processingStartedAt: null,
        providerRequestId,
        reasonCode: warningCount ? 'VALIDATION_WARNINGS' : 'VALIDATION_PASSED',
        lastError: warningCount
          ? 'Google validation returned warnings. Review the conversion setup.'
          : null,
        testCodeCiphertext: null,
        clickId: null,
        attributionEventAt: null,
        eventSourceUrl: null,
      },
    });
  }
  markDelivered(
    id: string,
    providerRequestId: string | null,
    deliveredAt: Date,
    matchingReasonCode: string | null = null,
  ) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: {
        status: 'DELIVERED',
        attempts: { increment: 1 },
        processingStartedAt: null,
        deliveredAt,
        providerRequestId,
        lastError: null,
        testCodeCiphertext: null,
        reasonCode: matchingReasonCode,
        clickId: null,
        attributionEventAt: null,
        eventSourceUrl: null,
      },
    });
  }

  markFailed(
    id: string,
    status: Extract<ConversionDeliveryStatus, 'RETRY' | 'DEAD'>,
    nextAttemptAt: Date,
    error: string,
  ) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: {
        status,
        attempts: { increment: 1 },
        processingStartedAt: null,
        nextAttemptAt,
        lastError: error.slice(0, 2_000),
        ...(status === 'DEAD'
          ? {
              clickId: null,
              attributionEventAt: null,
              eventSourceUrl: null,
              testCodeCiphertext: null,
              routingEvidence: PrismaSql.DbNull,
            }
          : {}),
        reasonCode: /SOURCE_ROUTE_BLOCKED/.test(error)
          ? 'SOURCE_ROUTE_BLOCKED'
          : /EVENT_EXPIRED/.test(error)
            ? 'EVENT_EXPIRED'
            : /MATCH_ID_MISSING/.test(error)
              ? 'MISSING_MATCH_IDENTIFIER'
              : status === 'DEAD'
                ? 'PROVIDER_REJECTED'
                : 'PROVIDER_RETRY',
      },
    });
  }

  pauseForBilling(id: string, nextAttemptAt: Date) {
    return prisma.conversionDelivery.update({
      where: { id },
      data: {
        status: 'RETRY',
        processingStartedAt: null,
        nextAttemptAt,
        reasonCode: 'ENTITLEMENT_BLOCKED',
        lastError:
          'Delivery paused because the current Metrico subscription does not authorize this provider',
      },
    });
  }

  listDeliveries(
    storeId: string,
    input: { provider?: AdvertisingProvider; status?: ConversionDeliveryStatus; limit: number },
  ) {
    return prisma.conversionDelivery.findMany({
      where: {
        storeId,
        isTestDelivery: false,
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.status ? { status: input.status } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit,
      select: {
        id: true,
        provider: true,
        eventKey: true,
        eventName: true,
        shopifyOrderId: true,
        sourceOrderId: true,
        eventAt: true,
        value: true,
        currencyCode: true,
        status: true,
        attempts: true,
        nextAttemptAt: true,
        deliveredAt: true,
        providerRequestId: true,
        lastError: true,
        reasonCode: true,
        routingEvidence: true,
        createdAt: true,
        destination: { select: { id: true, externalId: true, displayName: true } },
      },
    });
  }
}
