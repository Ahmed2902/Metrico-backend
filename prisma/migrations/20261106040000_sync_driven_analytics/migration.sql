BEGIN;
CREATE TABLE "StoreDataRevision" (
  "storeId" UUID PRIMARY KEY REFERENCES "Store"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  revision BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE "AnalyticsReadCache" (
  "storeId" UUID NOT NULL REFERENCES "Store"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  namespace TEXT NOT NULL,
  "keyHash" TEXT NOT NULL,
  revision BIGINT NOT NULL,
  payload JSONB NOT NULL,
  PRIMARY KEY ("storeId", namespace, "keyHash")
);
CREATE INDEX "InventorySnapshot_item_location_created_idx" ON "InventorySnapshot"("inventoryItemId", "locationId", "createdAt");
CREATE TABLE "WorkerSignal" (name TEXT PRIMARY KEY, "dueAt" TIMESTAMP(3) NOT NULL);
CREATE INDEX "WorkerSignal_dueAt_idx" ON "WorkerSignal"("dueAt");

-- No payloads or customer data in notifications. Pending deadlines survive process restarts.
CREATE FUNCTION metrico_schedule_work(task_name TEXT, due_at TIMESTAMPTZ) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF due_at IS NULL THEN RETURN; END IF;
  INSERT INTO "WorkerSignal" (name, "dueAt") VALUES (task_name, due_at AT TIME ZONE 'UTC')
  ON CONFLICT (name) DO UPDATE SET "dueAt" = EXCLUDED."dueAt"
    WHERE "WorkerSignal"."dueAt" > EXCLUDED."dueAt";
  IF FOUND THEN PERFORM pg_notify('metrico_work', task_name); END IF;
END;
$$;

-- Provider timestamps, credentials, sync cursors and observation timestamps are bookkeeping.
-- Only changes to canonical business fields can invalidate persisted analytics.
CREATE FUNCTION metrico_analytics_value(value JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
 SELECT value - ARRAY['updatedAt','createdAt','rawJson','syncedAt','lastSyncedAt','lastReconciledAt',
   'lastReconciliationAt','lastObservedAt','lastSeenAt','sourceUpdatedAt','shopifyUpdatedAt','tiktokUpdatedAt','metaUpdatedAt',
   'nextReconciliationAt','reconciliationClaimedAt','reconciliationIntervalMinutes',
   'accessTokenCiphertext','refreshTokenCiphertext','accessTokenExpiresAt','refreshTokenExpiresAt',
   'lastError','materializedAt','rollupDirtyAt','behaviorRolledUpAt','behaviorRolledStartedAt',
   'attributionRolledUpAt','attributionRolledStartedAt','lastSourceReceivedAt',
   'orderLinkAttemptCount','orderLinkNextAttemptAt','matchEvidenceExpiresAt']
 || CASE WHEN value->'rawJson' ? 'selectedOptions' THEN jsonb_build_object('selectedOptions', value->'rawJson'->'selectedOptions') ELSE '{}'::jsonb END;
$$;

CREATE FUNCTION metrico_source_store(table_name TEXT, value JSONB) RETURNS UUID
LANGUAGE plpgsql STABLE AS $$
DECLARE result UUID;
BEGIN
  IF table_name = 'Store' THEN RETURN (value->>'id')::uuid; END IF;
  IF value ? 'storeId' THEN RETURN (value->>'storeId')::uuid; END IF;
  IF value ? 'accountId' THEN
    SELECT "storeId" INTO result FROM "AdvertisingAccount" WHERE id = (value->>'accountId')::uuid;
  ELSIF value ? 'adAccountId' THEN
    SELECT "storeId" INTO result FROM "MetaAdAccount" WHERE id = (value->>'adAccountId')::uuid;
  ELSIF value ? 'advertiserDbId' THEN
    SELECT "storeId" INTO result FROM "TikTokAdvertiser" WHERE id = (value->>'advertiserDbId')::uuid;
  ELSIF value ? 'orderId' THEN
    SELECT "storeId" INTO result FROM "Order" WHERE id = (value->>'orderId')::uuid;
  ELSIF value ? 'orderLineItemId' THEN
    SELECT o."storeId" INTO result FROM "Order" o JOIN "OrderLineItem" l ON l."orderId" = o.id WHERE l.id = (value->>'orderLineItemId')::uuid;
  ELSIF value ? 'inventoryItemId' THEN
    SELECT "storeId" INTO result FROM "InventoryItem" WHERE id = (value->>'inventoryItemId')::uuid;
  ELSIF value ? 'variantId' THEN
    SELECT "storeId" INTO result FROM "ProductVariant" WHERE id = (value->>'variantId')::uuid;
  ELSIF value ? 'productId' THEN
    SELECT "storeId" INTO result FROM "Product" WHERE id = (value->>'productId')::uuid;
  ELSIF value ? 'adId' THEN
    SELECT a."storeId" INTO result FROM "AdvertisingAd" ad JOIN "AdvertisingAccount" a ON a.id = ad."accountId" WHERE ad.id = (value->>'adId')::uuid;
  ELSIF value ? 'collectionId' THEN
    SELECT "storeId" INTO result FROM "Collection" WHERE id = (value->>'collectionId')::uuid;
  ELSIF value ? 'restockId' THEN
    SELECT "storeId" INTO result FROM "Restock" WHERE id = (value->>'restockId')::uuid;
  ELSIF value ? 'sessionId' THEN
    SELECT "storeId" INTO result FROM "StorefrontSession" WHERE id = (value->>'sessionId')::uuid;
  END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION invalidate_commerce_evaluation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_store UUID; record_json JSONB;
BEGIN
  -- Daily observations can be appended without changing quantities. The current-level mutation
  -- already invalidates when stock changes; history observations alone never start reevaluation.
  IF TG_TABLE_NAME = 'InventorySnapshot' THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND metrico_analytics_value(to_jsonb(OLD)) = metrico_analytics_value(to_jsonb(NEW)) THEN RETURN NULL; END IF;
  record_json := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  target_store := metrico_source_store(TG_TABLE_NAME, record_json);
  IF target_store IS NULL OR NOT EXISTS (SELECT 1 FROM "Store" WHERE id = target_store) THEN RETURN NULL; END IF;
  INSERT INTO "StoreDataRevision" ("storeId", revision) VALUES (target_store, 1)
    ON CONFLICT ("storeId") DO UPDATE SET revision = "StoreDataRevision".revision + 1;
  -- Obsolete report keys must not grow indefinitely when merchants explore many date ranges.
  DELETE FROM "AnalyticsReadCache" WHERE "storeId" = target_store;
  UPDATE "CommerceEvaluation" SET generation = generation + 1, "nextRefreshAt" = CURRENT_TIMESTAMP,
    snapshot = NULL WHERE "storeId" = target_store;
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'Order' THEN
    DELETE FROM "CommerceBrief" WHERE "storeId" = target_store;
  END IF;
  -- Incoming Shopify deltas enqueue conversion/journey work, never a full provider fetch.
  IF TG_TABLE_NAME = 'Order' THEN
    PERFORM metrico_schedule_work('conversionEnqueue', CURRENT_TIMESTAMP);
    PERFORM metrico_schedule_work('pixelJourney', CURRENT_TIMESTAMP);
    PERFORM metrico_schedule_work('pixelBehavior', CURRENT_TIMESTAMP);
    PERFORM metrico_schedule_work('pixelAttribution', CURRENT_TIMESTAMP);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER commerce_store_currency_timezone_dirty ON "Store";
CREATE TRIGGER commerce_store_currency_timezone_dirty AFTER UPDATE ON "Store"
  FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();

-- The original commerce triggers keep using the corrected function. Other analytics inputs use
-- the same transactional revision; sync success/failure itself is deliberately not an input.
DO $$ DECLARE table_name TEXT; BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'Collection','ProductCollection','VariantCost','Restock','RestockLine',
    'AdvertisingAccount','AdvertisingCampaign','AdvertisingGroup','AdvertisingCreative','AdvertisingAd',
    'AdvertisingDailyMetric','AdvertisingProductMapping','AdvertisingCollectionMapping',
    'MetaAdAccount','MetaCampaign','MetaAdSet','MetaCreative','MetaAd','MetaInsightDaily',
    'TikTokAdvertiser','TikTokCampaign','TikTokAdGroup','TikTokAd','TikTokInsightDaily',
    'MetaConnection','TikTokConnection','GoogleAdsConnection','GoogleAdsCustomer',
    'StorefrontEvent','StorefrontSession','StorefrontBehaviorDaily','StorefrontAttributionDaily',
    'StorefrontAttributionPathDaily','StorefrontMetaTargetEvidenceDaily',
    'StorefrontConsentWithdrawal','ConversionDestination','StoreSubscription',
    'RecommendationLifecycle'
  ] LOOP
    EXECUTE format('CREATE TRIGGER metrico_source_changed AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation()', table_name);
  END LOOP;
END $$;

CREATE FUNCTION metrico_queue_signal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE value JSONB := to_jsonb(NEW); due_at TIMESTAMPTZ; task_name TEXT;
BEGIN
  IF TG_TABLE_NAME = 'WebhookDelivery' THEN
    IF NEW.status::text IN ('QUEUED','FAILED') AND NEW.attempts < 5 THEN due_at := COALESCE(NEW."nextAttemptAt", CURRENT_TIMESTAMP);
    ELSIF NEW.status::text = 'PROCESSING' THEN due_at := NEW."processingStartedAt" + CASE WHEN NEW.provider::text = 'TIKTOK' THEN interval '5 minutes' ELSE interval '15 minutes' END + interval '1 second'; END IF;
    task_name := CASE NEW.provider::text WHEN 'SHOPIFY' THEN 'shopifyWebhook' WHEN 'TIKTOK' THEN 'tiktokWebhook' END;
  ELSIF TG_TABLE_NAME = 'SyncRun' THEN
    IF NEW.provider::text = 'SHOPIFY' AND NEW."resourceType" = 'CatalogInventory' AND NEW."activeQueueKey" IS NOT NULL THEN
      IF NEW.status::text = 'PENDING' THEN due_at := CURRENT_TIMESTAMP;
      ELSIF NEW.status::text = 'RUNNING' THEN due_at := COALESCE(NEW."leaseExpiresAt", NEW."startedAt" + interval '30 minutes'); END IF;
      task_name := 'shopifySync';
    END IF;
  ELSIF TG_TABLE_NAME IN ('ConversionDelivery','AuthEmailDelivery') THEN
    task_name := CASE TG_TABLE_NAME WHEN 'ConversionDelivery' THEN 'conversionDelivery' ELSE 'authEmail' END;
    IF value->>'status' IN ('PENDING','RETRY') THEN due_at := (value->>'nextAttemptAt')::timestamptz;
    ELSIF value->>'status' = 'PROCESSING' THEN due_at := (value->>'processingStartedAt')::timestamptz + CASE WHEN TG_TABLE_NAME = 'ConversionDelivery' THEN interval '10 minutes' ELSE interval '5 minutes' END + interval '1 second'; END IF;
  ELSIF TG_TABLE_NAME = 'ShopifyConnection' AND value->>'status' = 'ACTIVE' THEN
    task_name := 'reconciliation';
    due_at := CASE WHEN NEW."reconciliationClaimedAt" IS NOT NULL THEN NEW."reconciliationClaimedAt" + interval '30 minutes' ELSE NEW."nextReconciliationAt" END;
  ELSIF TG_TABLE_NAME = 'AdvertisingReconciliationState' THEN
    task_name := 'advertising';
    IF NEW.status::text = 'IDLE' THEN due_at := LEAST(NEW."nextDailyAt", NEW."nextCatalogAt", NEW."manualRequestedAt");
    ELSIF NEW.status::text = 'BACKOFF' THEN due_at := NEW."retryAt";
    ELSIF NEW.status::text = 'RUNNING' THEN due_at := NEW."claimedAt" + interval '60 minutes'; END IF;
  ELSIF TG_TABLE_NAME = 'StorefrontSessionRepair' THEN
    task_name := 'pixelJourney'; due_at := CURRENT_TIMESTAMP;
  ELSIF TG_TABLE_NAME = 'StorefrontSession' THEN
    IF TG_OP = 'INSERT' OR OLD."rollupDirtyAt" IS DISTINCT FROM NEW."rollupDirtyAt" OR OLD."orderId" IS DISTINCT FROM NEW."orderId" THEN
      PERFORM metrico_schedule_work('pixelBehavior', CURRENT_TIMESTAMP);
      PERFORM metrico_schedule_work('pixelAttribution', CURRENT_TIMESTAMP);
    END IF;
    IF NEW."orderLinkStatus"::text = 'PENDING' THEN
      task_name := 'pixelJourney'; due_at := COALESCE(NEW."orderLinkNextAttemptAt", CURRENT_TIMESTAMP);
    END IF;
  ELSIF TG_TABLE_NAME IN ('StorefrontEvent','ConversionDestination','StoreSubscription') THEN
    IF TG_OP = 'INSERT' OR metrico_analytics_value(to_jsonb(OLD)) IS DISTINCT FROM metrico_analytics_value(to_jsonb(NEW)) THEN
      PERFORM metrico_schedule_work('conversionEnqueue', CURRENT_TIMESTAMP);
      IF TG_TABLE_NAME = 'StorefrontEvent' THEN PERFORM metrico_schedule_work('pixelJourney', CURRENT_TIMESTAMP);
      ELSE PERFORM metrico_schedule_work('conversionDelivery', CURRENT_TIMESTAMP); END IF;
    END IF;
  ELSIF TG_TABLE_NAME IN ('MetaConnection','TikTokConnection','GoogleAdsConnection') THEN
    -- Ensure a first import when the merchant has connected/configured an advertising account.
    IF TG_OP = 'INSERT' OR metrico_analytics_value(to_jsonb(OLD)) IS DISTINCT FROM metrico_analytics_value(to_jsonb(NEW)) THEN
      task_name := 'advertising'; due_at := CURRENT_TIMESTAMP;
    END IF;
  END IF;
  IF task_name IS NOT NULL THEN PERFORM metrico_schedule_work(task_name, due_at); END IF;
  RETURN NULL;
END;
$$;
DO $$ DECLARE table_name TEXT; BEGIN
  FOREACH table_name IN ARRAY ARRAY['WebhookDelivery','SyncRun','AuthEmailDelivery','ConversionDelivery',
    'ShopifyConnection','AdvertisingReconciliationState','StorefrontSessionRepair','StorefrontSession',
    'StorefrontEvent','ConversionDestination','StoreSubscription','MetaConnection','TikTokConnection','GoogleAdsConnection'] LOOP
    EXECUTE format('CREATE TRIGGER metrico_work_available AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION metrico_queue_signal()', table_name);
  END LOOP;
END $$;

-- After a bounded batch, retain the next real future deadline. NOTIFY is a wake-up hint;
-- authoritative payloads/leases remain in the domain tables. Overdue unclaimable deliveries do
-- not cause an idle loop; eligibility changes emit another signal.
CREATE FUNCTION metrico_next_work_deadline(task_name TEXT) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql STABLE AS $$
DECLARE result TIMESTAMPTZ;
BEGIN
  IF task_name IN ('shopifyWebhook','tiktokWebhook') THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE WHEN status::text = 'PROCESSING' THEN "processingStartedAt" +
        CASE WHEN provider::text = 'TIKTOK' THEN interval '5 minutes' ELSE interval '15 minutes' END + interval '1 second'
        ELSE "nextAttemptAt" END AS at
      FROM "WebhookDelivery" WHERE provider::text = CASE task_name WHEN 'shopifyWebhook' THEN 'SHOPIFY' ELSE 'TIKTOK' END
        AND attempts < 5 AND status::text IN ('QUEUED','FAILED','PROCESSING')
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'shopifySync' THEN
    SELECT MIN(COALESCE("leaseExpiresAt", "startedAt" + interval '30 minutes')) INTO result
      FROM "SyncRun" WHERE provider::text='SHOPIFY' AND "resourceType"='CatalogInventory'
      AND "activeQueueKey" IS NOT NULL AND status::text='RUNNING'
      AND COALESCE("leaseExpiresAt", "startedAt" + interval '30 minutes') > CURRENT_TIMESTAMP;
  ELSIF task_name = 'authEmail' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE WHEN status::text='PROCESSING' THEN "processingStartedAt" + interval '5 minutes 1 second' ELSE "nextAttemptAt" END AS at
      FROM "AuthEmailDelivery" WHERE status::text IN ('PENDING','PROCESSING')
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'conversionDelivery' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE WHEN status::text='PROCESSING' THEN "processingStartedAt" + interval '10 minutes 1 second' ELSE "nextAttemptAt" END AS at
      FROM "ConversionDelivery" WHERE status::text IN ('PENDING','RETRY','PROCESSING')
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'reconciliation' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE WHEN "reconciliationClaimedAt" IS NOT NULL THEN "reconciliationClaimedAt" + interval '30 minutes' ELSE "nextReconciliationAt" END AS at
      FROM "ShopifyConnection" WHERE status::text='ACTIVE'
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'advertising' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE status::text WHEN 'RUNNING' THEN "claimedAt" + interval '60 minutes'
        WHEN 'BACKOFF' THEN "retryAt" ELSE LEAST("nextDailyAt", "nextCatalogAt", "manualRequestedAt") END AS at
      FROM "AdvertisingReconciliationState" WHERE status::text <> 'SUSPENDED'
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'pixelJourney' THEN
    SELECT MIN("orderLinkNextAttemptAt") INTO result FROM "StorefrontSession"
      WHERE "orderLinkStatus"::text='PENDING' AND "orderLinkNextAttemptAt" > CURRENT_TIMESTAMP;
  END IF;
  RETURN result;
END;
$$;
REVOKE EXECUTE ON FUNCTION metrico_next_work_deadline(TEXT) FROM PUBLIC;

-- Existing stores adopt the 24-hour cadence without forcing an extra import on deployment.
UPDATE "ShopifyConnection" SET "reconciliationIntervalMinutes" = 1440,
  "nextReconciliationAt" = COALESCE("lastSyncedAt" + interval '24 hours', CURRENT_TIMESTAMP)
  WHERE status = 'ACTIVE';
UPDATE "AdvertisingReconciliationState" SET "urgentAt" = NULL, "urgentKinds" = '{}',
  "nextCatalogAt" = CASE WHEN "nextCatalogAt" IS NOT NULL THEN "nextDailyAt" END;
-- Existing valid snapshots are reusable regardless of their old 15-minute expiration.
UPDATE "CommerceEvaluation" SET "nextRefreshAt" = timestamp '9999-01-01' WHERE snapshot IS NOT NULL;

ALTER TABLE "StoreDataRevision" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AnalyticsReadCache" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WorkerSignal" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "StoreDataRevision", "AnalyticsReadCache", "WorkerSignal" FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION metrico_schedule_work(TEXT,TIMESTAMPTZ), metrico_source_store(TEXT,JSONB) FROM PUBLIC;
DO $$ DECLARE role_name TEXT; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON "StoreDataRevision", "AnalyticsReadCache", "WorkerSignal" FROM %I', role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
