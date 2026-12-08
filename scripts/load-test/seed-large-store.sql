-- AHM-229 load test: one synthetic store with a large history, written by generate_series so it takes seconds, not hours.
-- Usage:  psql "$DATABASE_URL" -v orders=200000 -v shipments=100000 -v days=730 -f scripts/load-test/seed-large-store.sql
-- Everything is invented. The store is named "Load test store" and its domain starts with `loadtest-`, so it is easy to find and drop.
\set ON_ERROR_STOP on
\if :{?orders} \else \set orders 200000 \endif
\if :{?shipments} \else \set shipments 100000 \endif
\if :{?days} \else \set days 730 \endif

BEGIN;
-- Needs a superuser. Skips triggers and foreign-key checks for this transaction only. The per-row commerce_*_dirty triggers
-- touch the store's CommerceEvaluation row for every inserted order and line; with them on, 40,000 lines took 30 seconds in
-- one transaction, with them off the whole 200,000-order store takes under 30 seconds (see docs/LOAD_TEST.md).
-- The ids below are generated consistently, so nothing is left dangling.
SET LOCAL session_replication_role = replica;
SELECT set_config('loadtest.orders', :'orders', true), set_config('loadtest.shipments', :'shipments', true), set_config('loadtest.days', :'days', true);

CREATE TEMP TABLE lt AS SELECT gen_random_uuid() AS store_id, gen_random_uuid() AS user_id, gen_random_uuid() AS meta_conn, gen_random_uuid() AS meta_acct, gen_random_uuid() AS courier_conn,
  substr(md5(random()::text), 1, 8) AS tag;

INSERT INTO "Store" (id, "shopifyShopId", name, "myshopifyDomain", "currencyCode", "ianaTimezone", "updatedAt")
SELECT store_id, 'gid://shopify/Shop/lt-' || tag, 'Load test store', 'loadtest-' || tag || '.myshopify.com', 'EGP', 'Africa/Cairo', now() FROM lt;
INSERT INTO "User" (id, email, name, "updatedAt") SELECT user_id, 'loadtest-' || tag || '@identity.invalid', 'Load Tester', now() FROM lt;
INSERT INTO "StoreMembership" (id, "userId", "storeId", role, "updatedAt") SELECT gen_random_uuid(), user_id, store_id, 'OWNER', now() FROM lt;
INSERT INTO "ShopifyConnection" (id, "storeId", status, "accessTokenCiphertext", scopes, "apiVersion", "installedAt", "lastSyncedAt", "updatedAt")
SELECT gen_random_uuid(), store_id, 'ACTIVE', 'x', ARRAY['read_orders'], '2026-07', now() - interval '800 days', now() - interval '1 hour', now() FROM lt;
INSERT INTO "StoreSubscription" (id, "storeId", "selectedPlan", status, provider, "trialStartedAt", "trialEndsAt", "currentPeriodEndsAt", "updatedAt")
SELECT gen_random_uuid(), store_id, 'PRO', 'ACTIVE', 'INTERNAL', now() - interval '800 days', now() - interval '700 days', now() + interval '30 days', now() FROM lt;

-- Catalogue: 2,000 products with 3 variants each.
INSERT INTO "Product" (id, "storeId", "shopifyProductId", title, status, "updatedAt")
SELECT gen_random_uuid(), lt.store_id, 'gid://shopify/Product/' || g, 'Product ' || g, 'ACTIVE', now() FROM lt, generate_series(1, 2000) g;
INSERT INTO "ProductVariant" (id, "storeId", "productId", "shopifyVariantId", title, "updatedAt")
SELECT gen_random_uuid(), p."storeId", p.id, 'gid://shopify/ProductVariant/' || regexp_replace(p."shopifyProductId", '\D', '', 'g') || '-' || v, 'Variant ' || v, now()
FROM "Product" p, generate_series(1, 3) v WHERE p."storeId" = (SELECT store_id FROM lt);

-- Orders spread evenly over the last :days days, with a growing store (more recent days have more orders).
INSERT INTO "Order" (id, "storeId", "shopifyOrderId", name, "shopifyCreatedAt", "processedAt", "currencyCode", "displayFinancialStatus", "displayFulfillmentStatus",
  "currentSubtotalAmount", "currentShippingAmount", "currentTotalDiscountsAmount", "currentTotalTaxAmount", "currentTotalAmount", "customerKey", "customerOrderIndex",
  "sourceName", "isTest", "updatedAt")
SELECT gen_random_uuid(), lt.store_id, 'gid://shopify/Order/' || n, '#' || (1000 + n),
  ts, ts, 'EGP', CASE WHEN n % 40 = 0 THEN 'REFUNDED' ELSE 'PAID' END, 'FULFILLED',
  amount, 50, 0, 0, amount + 50, md5('customer-' || (n % 60000)), 1 + (n / 60000), CASE WHEN n % 3 = 0 THEN 'web' ELSE 'shopify_draft_order' END, false, now()
FROM lt, LATERAL (
  SELECT n, now() - interval '1 day' * (current_setting('loadtest.days')::int * power(random(), 1.5)) AS ts, round((200 + random() * 2800)::numeric, 2) AS amount
  FROM generate_series(1, current_setting('loadtest.orders')::int) n
) o;

-- Two line items per order, each pointing at one of the store's variants.
CREATE TEMP TABLE lt_variants AS SELECT v.id, v."productId", v."shopifyVariantId", p."shopifyProductId", row_number() OVER (ORDER BY v.id) AS rn
FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId" WHERE v."storeId" = (SELECT store_id FROM lt);
-- Without this index and ANALYZE the join below is a nested loop over 400,000 x 6,000 rows and does not finish.
CREATE INDEX ON lt_variants (rn);
ANALYZE lt_variants;
-- Pick the variants first, into a table of their own: a random() inside a join subquery is re-run for every outer row.
CREATE TEMP TABLE lt_picks AS
SELECT o.id AS order_id, o."shopifyOrderId" AS shopify_order_id, li, round((100 + random() * 900)::numeric, 2) AS price,
  (abs(hashtext(o.id::text || li)) % (SELECT count(*) FROM lt_variants)) + 1 AS pick
FROM "Order" o, generate_series(1, 2) li WHERE o."storeId" = (SELECT store_id FROM lt);
CREATE INDEX ON lt_picks (pick);
ANALYZE lt_picks;
INSERT INTO "OrderLineItem" (id, "orderId", "productId", "variantId", "shopifyLineItemId", "shopifyProductId", "shopifyVariantId", title, quantity, "currentQuantity",
  "originalUnitPrice", "originalTotal", "discountedTotal", "updatedAt")
SELECT gen_random_uuid(), k.order_id, v."productId", v.id, k.shopify_order_id || '/' || k.li, v."shopifyProductId", v."shopifyVariantId", 'Item ' || k.li, 1 + (k.li % 2), 1 + (k.li % 2),
  k.price, k.price * (1 + (k.li % 2)), k.price * (1 + (k.li % 2)), now()
FROM lt_picks k JOIN lt_variants v ON v.rn = k.pick;

-- Meta: one account, 20 campaigns, 100 ad sets, 400 ads, and a daily row per ad, campaign and the account.
INSERT INTO "AdConnection" (id, "storeId", provider, status, "accessTokenCiphertext", "apiVersion", "lastSyncedAt", "updatedAt")
SELECT meta_conn, store_id, 'META', 'ACTIVE', 'x', 'v26.0', now() - interval '1 hour', now() FROM lt;
INSERT INTO "MetaAdAccount" (id, "storeId", "adConnectionId", "metaAccountId", name, currency, selected, "updatedAt")
SELECT meta_acct, store_id, meta_conn, 'act_' || tag, 'Load test account', 'EGP', true, now() FROM lt;
INSERT INTO "MetaCampaign" (id, "adAccountId", "metaCampaignId", name, "updatedAt")
SELECT gen_random_uuid(), lt.meta_acct, 'camp-' || c, 'Campaign ' || c, now() FROM lt, generate_series(1, 20) c;
INSERT INTO "MetaAdSet" (id, "adAccountId", "campaignId", "metaAdSetId", name, "updatedAt")
SELECT gen_random_uuid(), c."adAccountId", c.id, 'adset-' || substr(c."metaCampaignId", 6) || '-' || s, 'Ad set ' || s, now()
FROM "MetaCampaign" c, generate_series(1, 5) s WHERE c."adAccountId" = (SELECT meta_acct FROM lt);
INSERT INTO "MetaAd" (id, "adAccountId", "campaignId", "adSetId", "metaAdId", name, "updatedAt")
SELECT gen_random_uuid(), s."adAccountId", s."campaignId", s.id, 'ad-' || substr(s."metaAdSetId", 7) || '-' || a, 'Ad ' || a, now()
FROM "MetaAdSet" s, generate_series(1, 4) a WHERE s."adAccountId" = (SELECT meta_acct FROM lt);

INSERT INTO "MetaInsightDaily" (id, "insightKey", "adAccountId", "campaignId", "adSetId", "adId", level, date, "accountCurrency", spend, impressions, clicks, "syncedAt", "updatedAt")
SELECT gen_random_uuid(), 'ad:' || a.id || ':' || d::date, a."adAccountId", a."campaignId", a."adSetId", a.id, 'AD', d::date, 'EGP',
  round((5 + random() * 95)::numeric, 2), (500 + random() * 20000)::int, (5 + random() * 400)::int, now(), now()
FROM "MetaAd" a, generate_series(current_date - (current_setting('loadtest.days')::int - 1), current_date, interval '1 day') d WHERE a."adAccountId" = (SELECT meta_acct FROM lt);
INSERT INTO "MetaInsightDaily" (id, "insightKey", "adAccountId", "campaignId", level, date, "accountCurrency", spend, impressions, clicks, "syncedAt", "updatedAt")
SELECT gen_random_uuid(), 'campaign:' || c.id || ':' || d::date, c."adAccountId", c.id, 'CAMPAIGN', d::date, 'EGP',
  round((100 + random() * 1900)::numeric, 2), (10000 + random() * 400000)::int, (100 + random() * 8000)::int, now(), now()
FROM "MetaCampaign" c, generate_series(current_date - (current_setting('loadtest.days')::int - 1), current_date, interval '1 day') d WHERE c."adAccountId" = (SELECT meta_acct FROM lt);
INSERT INTO "MetaInsightDaily" (id, "insightKey", "adAccountId", level, date, "accountCurrency", spend, impressions, clicks, "syncedAt", "updatedAt")
SELECT gen_random_uuid(), 'account:' || lt.meta_acct || ':' || d::date, lt.meta_acct, 'ACCOUNT', d::date, 'EGP', round((2000 + random() * 38000)::numeric, 2), (200000 + random() * 8000000)::int, (2000 + random() * 160000)::int, now(), now()
FROM lt, generate_series(current_date - (current_setting('loadtest.days')::int - 1), current_date, interval '1 day') d;

-- Courier: one Bosta connection and a shipment for each of the first :shipments orders, with one to three events.
INSERT INTO "CourierConnection" (id, "storeId", provider, status, "credentialCiphertext", "updatedAt") SELECT courier_conn, store_id, 'BOSTA', 'ACTIVE', 'x', now() FROM lt;
INSERT INTO "CourierShipment" (id, "storeId", "courierConnectionId", provider, "providerShipmentId", "trackingNumber", "merchantReference", status, "statusOccurredAt", "codAmount", "currencyCode",
  "shippingFeeAmount", "destinationCity", "providerCreatedAt", "linkedOrderId", "lastSeenAt", "updatedAt")
SELECT gen_random_uuid(), o."storeId", (SELECT courier_conn FROM lt), 'BOSTA', 'ship-' || n, 'TRK' || n, o.name,
  (ARRAY['DELIVERED','DELIVERED','DELIVERED','DELIVERED','DELIVERED','DELIVERED','DELIVERED','RETURNED','DELIVERY_FAILED','IN_TRANSIT'])[1 + (n % 10)]::"ShipmentStatus",
  o."shopifyCreatedAt" + interval '3 days', o."currentTotalAmount", 'EGP', 60, (ARRAY['Cairo','Giza','Alexandria','Mansoura','Tanta'])[1 + (n % 5)], o."shopifyCreatedAt", o.id, now(), now()
FROM (SELECT o.*, row_number() OVER (ORDER BY o."shopifyCreatedAt") AS n FROM "Order" o WHERE o."storeId" = (SELECT store_id FROM lt)) o
WHERE o.n <= current_setting('loadtest.shipments')::int;
INSERT INTO "CourierShipmentEvent" (id, "storeId", "shipmentId", "occurredAt", status, source)
SELECT gen_random_uuid(), s."storeId", s.id, s."providerCreatedAt" + (e || ' days')::interval, CASE e WHEN 0 THEN 'CREATED' WHEN 1 THEN 'IN_TRANSIT' ELSE s.status::text END::"ShipmentStatus", 'WEBHOOK'
FROM "CourierShipment" s, generate_series(0, 2) e WHERE s."storeId" = (SELECT store_id FROM lt);

SELECT store_id AS "STORE_ID", user_id AS "USER_ID" FROM lt \gset
COMMIT;
ANALYZE;
\echo STORE_ID=:STORE_ID
\echo USER_ID=:USER_ID
