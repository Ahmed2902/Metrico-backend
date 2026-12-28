import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { DEMO_PAID_VISIT, type DemoAdProvider } from './demo.ads.js';

/** Ordinary visits a day around the ones `demo.sessions.ts` writes: about one visit in thirty buys, as in a healthy store. */
const VISITS_PER_DAY = 270;
/** Visits this recent, and every visit that bought, keep their events too, so opening one shows its steps. */
const EVENT_DAYS = 3;

/** A repeatable number in [0, 1) for one visit and purpose. */
const unit = (salt: string) => Prisma.sql`((hashtext(key || ${salt}::text)::bigint + 2147483648) / 4294967296.0)`;

/** A repeatable id made in SQL, in the form `demoId` gives: the version and variant of a real UUID, which the routes check. */
const uuid = (text: Prisma.Sql) => Prisma.sql`overlay(overlay(md5(${text}) placing '4' from 13 for 1) placing 'a' from 17 for 1)::uuid`;

/**
 * The visits behind the orders the pixel saw, and the many visits that bought nothing. Written in bulk by the database itself, because
 * row by row they would slow the demo down. The daily counts are added up from the same rows, so a page that reads visits and a page
 * that reads daily counts agree. An order without attribution evidence stays an order the pixel never saw.
 */
export async function seedDemoVisits(client: PrismaClient, input: {
  storeId: string; origin: string; now: Date;
  /** Each day of the demo with the moment it starts in the store's timezone. `recent` days lose more people at checkout. */
  days: Array<{ date: string; startsAt: Date; recent: boolean }>;
  /** Campaigns that bring ordinary visits, with the tag their links carry. */
  campaigns: Array<{ provider: DemoAdProvider; externalId: string; utm: string; brings: boolean }>;
  products: Array<{ productId: string; variantId: string; shopifyProductId: string; shopifyVariantId: string }>;
}) {
  const { storeId, origin, now } = input;
  const days = Prisma.join(input.days.map((d, n) => Prisma.sql`(${n}::int, ${d.date}::date, ${d.startsAt}::timestamp, ${d.recent}::boolean)`));
  const campaigns = Prisma.join(input.campaigns.map((c) => {
    const visit = DEMO_PAID_VISIT[c.provider];
    return Prisma.sql`(${c.externalId}::text, ${c.utm}::text, ${visit.source}::text, ${visit.utmSource}::text, ${visit.utmMedium}::text, ${visit.channel}::text)`;
  }));
  const bringing = input.campaigns.filter((c) => c.brings);
  const products = Prisma.join(input.products.map((p, n) => Prisma.sql`(${n}::int, ${p.productId}::uuid, ${p.variantId}::uuid, ${p.shopifyProductId}::text, ${p.shopifyVariantId}::text)`));

  await client.$executeRaw(Prisma.sql`
    CREATE TEMP TABLE demo_visit AS
    WITH days(n, day, starts_at, recent) AS (VALUES ${days}),
    campaigns(external_id, utm, source, utm_source, utm_medium, channel) AS (VALUES ${campaigns}),
    products(n, product_id, variant_id, external_product, external_variant) AS (VALUES ${products}),
    browse AS (
      SELECT day::text || ':' || g AS key, day, recent, starts_at FROM days, generate_series(1, ${VISITS_PER_DAY}::int + (days.n * 37) % 40) g
    ), looked AS (
      SELECT key, day, recent, starts_at + (8 + 15 * ${unit('at')}) * interval '1 hour' AS started_at, ${unit('from')} AS came, ${unit('far')} AS far,
        (ARRAY[${Prisma.join(bringing.map((c) => c.externalId))}]::text[])[1 + floor(${unit('campaign')} * ${bringing.length}::int)::int] AS campaign,
        floor(${unit('product')} * ${input.products.length}::int)::int AS product_n
      FROM browse
    ), bought AS (
      SELECT DISTINCT ON (o."id") o."id"::text AS key, d.day, o."processedAt" AS ended_at, o."id" AS order_id, o."shopifyOrderId" AS external_order,
        CASE WHEN a."channel" = 'ORGANIC_SEARCH' THEN 'GOOGLE' ELSE 'DIRECT' END AS came_from,
        a."touches"->0->>'campaignExternalId' AS campaign, l."productId" AS product_id, l."variantId" AS variant_id, l."shopifyProductId" AS external_product, l."shopifyVariantId" AS external_variant
      FROM "Order" o
      JOIN "OrderAttributionEvidence" a ON a."orderId" = o."id"
      JOIN "OrderLineItem" l ON l."orderId" = o."id"
      JOIN days d ON o."processedAt" >= d.starts_at AND o."processedAt" < d.starts_at + interval '1 day'
      WHERE o."storeId" = ${storeId}::uuid AND NOT EXISTS (SELECT 1 FROM "StorefrontSession" s WHERE s."orderId" = o."id")
      ORDER BY o."id", a."version" DESC, l."id"
    ), visits AS (
      SELECT key, day, started_at, started_at + (20 + 400 * ${unit('long')}) * interval '1 second' AS ended_at,
        CASE WHEN came < 0.70 THEN 'GOOGLE' WHEN came < 0.88 THEN 'DIRECT' WHEN came < 0.95 THEN 'REFERRER' ELSE 'EMAIL' END AS came_from,
        CASE WHEN came < 0.45 THEN campaign END AS campaign,
        far < 0.78 AS viewed, far < 0.1 AS carted, far < 0.075 AS saw_cart, far < (CASE WHEN recent THEN 0.04 ELSE 0.02 END) AS checkout,
        NULL::uuid AS order_id, NULL::text AS external_order, p.product_id, p.variant_id, p.external_product, p.external_variant
      FROM looked JOIN products p ON p.n = looked.product_n
      UNION ALL
      SELECT key, day, GREATEST(ended_at - (180 + 500 * ${unit('long')}) * interval '1 second', day_start), ended_at, came_from, campaign, TRUE, TRUE, TRUE, TRUE, order_id, external_order, product_id, variant_id, external_product, external_variant
      FROM (SELECT bought.*, days.starts_at AS day_start FROM bought JOIN days USING (day)) b
    )
    SELECT v.*, ${uuid(Prisma.sql`'demo-visit:' || ${storeId}::text || key`)} AS id, c.external_id IS NOT NULL AS paid, c.channel AS paid_channel, COALESCE(c.source, v.came_from) AS source,
      COALESCE(c.utm_source, CASE v.came_from WHEN 'EMAIL' THEN 'newsletter' END) AS utm_source, COALESCE(c.utm_medium, CASE v.came_from WHEN 'EMAIL' THEN 'email' END) AS utm_medium, COALESCE(c.utm, CASE v.came_from WHEN 'EMAIL' THEN 'weekly-news' END) AS utm,
      'demo-visitor-' || floor(${unit('who')} * 9000)::int AS visitor,
      CASE WHEN ${unit('device')} < 0.78 THEN 'MOBILE' WHEN ${unit('device')} < 0.96 THEN 'DESKTOP' ELSE 'TABLET' END AS device
    FROM visits v LEFT JOIN campaigns c ON c.external_id = v.campaign
    WHERE v.ended_at <= ${now}::timestamp`);

  await client.$executeRaw(Prisma.sql`
    INSERT INTO "StorefrontSession" ("id", "storeId", "browserSessionId", "anonymousVisitorId", "startedAt", "endedAt", "lastSourceReceivedAt", "eventCount", "pageViewCount", "productViewCount", "addToCartCount", "cartViewCount",
      "checkoutStartedAt", "checkoutCompletedAt", "shopifyOrderExternalId", "orderId", "orderLinkStatus", "landingPageUrl", "initialReferrerUrl", "deviceClass", "retentionExpiresAt", "materializedAt", "rollupDirtyAt",
      "behaviorRolledUpAt", "behaviorRolledStartedAt", "attributionRolledUpAt", "attributionRolledStartedAt", "updatedAt")
    SELECT id, ${storeId}::uuid, 'demo-' || id, visitor, started_at, ended_at, ended_at,
      1 + 2 * viewed::int + carted::int + saw_cart::int + checkout::int + (order_id IS NOT NULL)::int, 1 + viewed::int, viewed::int, carted::int, saw_cart::int,
      CASE WHEN checkout THEN started_at + (ended_at - started_at) * 0.8 END, CASE WHEN order_id IS NOT NULL THEN ended_at END, external_order, order_id,
      (CASE WHEN order_id IS NULL THEN 'NONE' ELSE 'LINKED' END)::"StorefrontOrderLinkStatus", ${origin}::text || '/', CASE source WHEN 'GOOGLE' THEN 'https://www.google.com/' WHEN 'REFERRER' THEN 'https://example.com/demo-guide' END, device,
      ${new Date(now.getTime() + 90 * 86_400_000)}::timestamp, ${now}::timestamp, ${now}::timestamp, ${now}::timestamp, started_at, ${now}::timestamp, started_at, ${now}::timestamp
    FROM demo_visit`);
  await client.$executeRaw(Prisma.sql`
    INSERT INTO "StorefrontSessionTouch" ("id", "sessionId", "ordinal", "eventAt", "source", "landingPageUrl", "referrerUrl", "utmSource", "utmMedium", "utmCampaign", "metaCampaignExternalId", "tiktokCampaignExternalId", "acquisitionChannel", "acquisitionProvider", "acquisitionBasis", "acquisitionPaid", "acquisitionVersion")
    SELECT ${uuid(Prisma.sql`'touch:' || id`)}, id, 0, started_at, (CASE source WHEN 'EMAIL' THEN 'UTM' ELSE source END)::"StorefrontJourneySource", ${origin}::text || '/',
      CASE source WHEN 'GOOGLE' THEN 'https://www.google.com/' WHEN 'REFERRER' THEN 'https://example.com/demo-guide' END,
      utm_source, utm_medium, utm, CASE WHEN source = 'META' THEN campaign END, CASE WHEN source = 'TIKTOK' THEN campaign END,
      CASE WHEN paid THEN paid_channel ELSE CASE source WHEN 'GOOGLE' THEN 'ORGANIC_SEARCH' WHEN 'DIRECT' THEN 'DIRECT' WHEN 'REFERRER' THEN 'REFERRAL' ELSE 'EMAIL' END END, CASE WHEN paid OR source = 'GOOGLE' THEN source END,
      CASE WHEN paid OR source = 'EMAIL' THEN 'UTM' WHEN source = 'DIRECT' THEN 'NO_EXTERNAL_EVIDENCE' ELSE 'REFERRER' END, CASE WHEN source <> 'DIRECT' THEN paid END, 1
    FROM demo_visit`);
  await client.$executeRaw(Prisma.sql`
    INSERT INTO "StorefrontSessionProduct" ("id", "sessionId", "identityKey", "shopifyProductExternalId", "shopifyVariantExternalId", "productId", "variantId", "resolutionStatus", "viewCount", "addToCartCount", "firstSeenAt", "lastSeenAt")
    SELECT ${uuid(Prisma.sql`'product:' || id`)}, id, external_variant, external_product, external_variant, product_id, variant_id, 'EXACT', 1, carted::int, started_at, ended_at FROM demo_visit WHERE viewed`);
  await client.$executeRaw(Prisma.sql`
    INSERT INTO "StorefrontEvent" ("id", "storeId", "eventId", "sessionId", "anonymousVisitorId", "eventName", "eventAt", "receivedAt", "consentState", "adSharingAllowed", "pageUrl", "landingPageUrl", "utmSource", "utmMedium", "utmCampaign", "deviceClass",
      "productExternalId", "variantExternalId", "quantity", "shopifyOrderExternalId", "retentionExpiresAt")
    SELECT ${uuid(Prisma.sql`'event:' || v.id || e.name || e.at`)}, ${storeId}::uuid, 'demo-' || md5('event:' || v.id || e.name || e.at), 'demo-' || v.id, v.visitor, e.name::"StorefrontEventName", v.started_at + (v.ended_at - v.started_at) * e.at, v.ended_at, 'GRANTED', FALSE,
      ${origin}::text || '/', ${origin}::text || '/', v.utm_source, v.utm_medium, v.utm, v.device,
      CASE WHEN e.name IN ('PRODUCT_VIEW', 'ADD_TO_CART') THEN v.external_product END, CASE WHEN e.name IN ('PRODUCT_VIEW', 'ADD_TO_CART') THEN v.external_variant END, CASE WHEN e.name = 'ADD_TO_CART' THEN 1 END,
      CASE WHEN e.name = 'CHECKOUT_COMPLETED' THEN v.external_order END, ${new Date(now.getTime() + 90 * 86_400_000)}::timestamp
    FROM demo_visit v
    JOIN (VALUES ('PAGE_VIEW', 0.0), ('PAGE_VIEW', 0.2), ('PRODUCT_VIEW', 0.25), ('ADD_TO_CART', 0.5), ('CART_VIEW', 0.6), ('BEGIN_CHECKOUT', 0.8), ('CHECKOUT_COMPLETED', 1.0)) AS e(name, at)
      ON e.at = 0 OR (e.at < 0.5 AND v.viewed) OR (e.name = 'ADD_TO_CART' AND v.carted) OR (e.name = 'CART_VIEW' AND v.saw_cart) OR (e.name = 'BEGIN_CHECKOUT' AND v.checkout) OR (e.name = 'CHECKOUT_COMPLETED' AND v.order_id IS NOT NULL)
    WHERE v.order_id IS NOT NULL OR v.started_at > ${new Date(now.getTime() - EVENT_DAYS * 86_400_000)}::timestamp`);

  // The same visits, added to the daily counts of the store, the collection and each product.
  const add = (group: Prisma.Sql, where: Prisma.Sql) => client.$executeRaw(Prisma.sql`
    UPDATE "StorefrontBehaviorDaily" b SET
      "sessionCount" = b."sessionCount" + v.visits, "pageViewCount" = b."pageViewCount" + v.pages, "productViewCount" = b."productViewCount" + v.viewed, "productViewSessionCount" = b."productViewSessionCount" + v.viewed,
      "addToCartCount" = b."addToCartCount" + v.carted, "addToCartSessionCount" = b."addToCartSessionCount" + v.carted, "cartViewCount" = b."cartViewCount" + v.saw_cart, "cartViewSessionCount" = b."cartViewSessionCount" + v.saw_cart,
      "cartViewCheckoutSessionCount" = b."cartViewCheckoutSessionCount" + v.checkout, "cartViewPurchaseSessionCount" = b."cartViewPurchaseSessionCount" + v.bought, "checkoutStartSessionCount" = b."checkoutStartSessionCount" + v.checkout,
      "checkoutCompletedSessionCount" = b."checkoutCompletedSessionCount" + v.bought, "linkedPurchaseSessionCount" = b."linkedPurchaseSessionCount" + v.bought
    FROM (SELECT day, ${group} AS product_id, COUNT(*)::int AS visits, SUM(1 + viewed::int)::int AS pages, SUM(viewed::int)::int AS viewed, SUM(carted::int)::int AS carted, SUM(saw_cart::int)::int AS saw_cart, SUM(checkout::int)::int AS checkout, COUNT(order_id)::int AS bought
      FROM demo_visit WHERE viewed OR ${group} IS NULL GROUP BY 1, 2) v
    WHERE b."storeId" = ${storeId}::uuid AND b."bucketDate" = v.day AND ${where}`);
  await add(Prisma.sql`NULL::uuid`, Prisma.sql`b."dimension" IN ('STORE', 'COLLECTION')`);
  await add(Prisma.sql`product_id`, Prisma.sql`b."dimension" = 'PRODUCT' AND b."productId" = v.product_id`);
  await client.$executeRaw(Prisma.sql`
    INSERT INTO "StorefrontAttributionDaily" ("id", "storeId", "bucketDate", "dimension", "dimensionKey", "source", "touchedSessionCount", "linkedPurchaseSessionCount", "firstTouchPurchaseSessionCount", "lastTouchPurchaseSessionCount", "singleTouchPurchaseSessionCount", "updatedAt")
    SELECT ${uuid(Prisma.sql`'attribution:' || ${storeId}::text || day || source`)}, ${storeId}::uuid, day, 'SOURCE', source, source::"StorefrontJourneySource", COUNT(*), COUNT(order_id), COUNT(order_id), COUNT(order_id), COUNT(order_id), ${now}::timestamp
    FROM (SELECT day, order_id, CASE source WHEN 'EMAIL' THEN 'UTM' ELSE source END AS source FROM demo_visit) v GROUP BY day, source
    ON CONFLICT ("storeId", "bucketDate", "dimension", "dimensionKey") DO UPDATE SET
      "touchedSessionCount" = "StorefrontAttributionDaily"."touchedSessionCount" + EXCLUDED."touchedSessionCount", "linkedPurchaseSessionCount" = "StorefrontAttributionDaily"."linkedPurchaseSessionCount" + EXCLUDED."linkedPurchaseSessionCount",
      "firstTouchPurchaseSessionCount" = "StorefrontAttributionDaily"."firstTouchPurchaseSessionCount" + EXCLUDED."firstTouchPurchaseSessionCount", "lastTouchPurchaseSessionCount" = "StorefrontAttributionDaily"."lastTouchPurchaseSessionCount" + EXCLUDED."lastTouchPurchaseSessionCount",
      "singleTouchPurchaseSessionCount" = "StorefrontAttributionDaily"."singleTouchPurchaseSessionCount" + EXCLUDED."singleTouchPurchaseSessionCount"`);
  await client.$executeRaw(Prisma.sql`DROP TABLE demo_visit`);
  // Visits written one by one say what they were opened on, too.
  await client.$executeRaw(Prisma.sql`UPDATE "StorefrontSession" SET "deviceClass" = CASE WHEN abs(hashtext("browserSessionId")) % 100 < 78 THEN 'MOBILE' WHEN abs(hashtext("browserSessionId")) % 100 < 96 THEN 'DESKTOP' ELSE 'TABLET' END WHERE "storeId" = ${storeId}::uuid AND "deviceClass" IS NULL`);
}
