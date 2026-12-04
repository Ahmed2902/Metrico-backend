-- One AdConnection row per store per advertising channel replaces MetaConnection, TikTokConnection
-- and GoogleAdsConnection. Existing rows are copied with their ids, so every child table keeps its
-- reference by renaming its connection column instead of rewriting data.

CREATE TABLE "AdConnection" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "provider" "AdvertisingProvider" NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "externalUserId" TEXT,
    "externalBusinessId" TEXT,
    "selectedAccountIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "selectedCatalogIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "accessTokenCiphertext" TEXT NOT NULL,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshTokenCiphertext" TEXT,
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "apiVersion" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "lastSyncedAt" TIMESTAMP(3),
    "lastSyncStatus" "SyncStatus",
    "lastSyncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AdConnection_pkey" PRIMARY KEY ("id")
);
-- Prisma maps `String[]` to nullable columns; the application never writes NULL, so enforce it.
ALTER TABLE "AdConnection"
  ALTER COLUMN "selectedAccountIds" SET NOT NULL,
  ALTER COLUMN "selectedCatalogIds" SET NOT NULL,
  ALTER COLUMN "scopes" SET NOT NULL;
CREATE UNIQUE INDEX "AdConnection_storeId_provider_key" ON "AdConnection"("storeId", "provider");
CREATE INDEX "AdConnection_provider_status_idx" ON "AdConnection"("provider", "status");
ALTER TABLE "AdConnection" ADD CONSTRAINT "AdConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "AdConnection" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "AdConnection" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "AdConnection" FROM authenticated; END IF;
END $$;

INSERT INTO "AdConnection" ("id","storeId","provider","status","externalUserId","externalBusinessId","selectedAccountIds","selectedCatalogIds","accessTokenCiphertext","accessTokenExpiresAt","scopes","apiVersion","lastSyncedAt","createdAt","updatedAt")
SELECT "id","storeId",'META',"status","metaUserId","metaBusinessId","selectedAdAccountIds","selectedCatalogIds","accessTokenCiphertext","tokenExpiresAt","scopes","apiVersion","lastSyncedAt","createdAt","updatedAt"
FROM "MetaConnection";

INSERT INTO "AdConnection" ("id","storeId","provider","status","externalUserId","externalBusinessId","selectedAccountIds","selectedCatalogIds","accessTokenCiphertext","accessTokenExpiresAt","refreshTokenCiphertext","refreshTokenExpiresAt","scopes","apiVersion","lastSyncedAt","createdAt","updatedAt")
SELECT "id","storeId",'TIKTOK',"status","openId","businessCenterId","selectedAdvertiserIds","selectedCatalogIds","accessTokenCiphertext","accessTokenExpiresAt","refreshTokenCiphertext","refreshTokenExpiresAt","scopes","apiVersion","lastSyncedAt","createdAt","updatedAt"
FROM "TikTokConnection";

INSERT INTO "AdConnection" ("id","storeId","provider","status","selectedAccountIds","accessTokenCiphertext","accessTokenExpiresAt","refreshTokenCiphertext","scopes","apiVersion","lastSyncedAt","lastSyncStatus","lastSyncError","createdAt","updatedAt")
SELECT "id","storeId",'GOOGLE_ADS',"status","selectedCustomerIds","accessTokenCiphertext","accessTokenExpiresAt","refreshTokenCiphertext","scopes","apiVersion","lastSyncedAt","lastSyncStatus","lastSyncError","createdAt","updatedAt"
FROM "GoogleAdsConnection";

-- Provider child tables: same ids, so only the column, constraint and index names change.
ALTER TABLE "MetaAdAccount" DROP CONSTRAINT "MetaAdAccount_metaConnectionId_fkey";
ALTER TABLE "MetaAdAccount" RENAME COLUMN "metaConnectionId" TO "adConnectionId";
ALTER INDEX "MetaAdAccount_metaConnectionId_idx" RENAME TO "MetaAdAccount_adConnectionId_idx";
ALTER TABLE "MetaAdAccount" ADD CONSTRAINT "MetaAdAccount_adConnectionId_fkey" FOREIGN KEY ("adConnectionId") REFERENCES "AdConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MetaProductCatalog" DROP CONSTRAINT "MetaProductCatalog_metaConnectionId_fkey";
ALTER TABLE "MetaProductCatalog" RENAME COLUMN "metaConnectionId" TO "adConnectionId";
ALTER INDEX "MetaProductCatalog_metaConnectionId_idx" RENAME TO "MetaProductCatalog_adConnectionId_idx";
ALTER TABLE "MetaProductCatalog" ADD CONSTRAINT "MetaProductCatalog_adConnectionId_fkey" FOREIGN KEY ("adConnectionId") REFERENCES "AdConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TikTokAdvertiser" DROP CONSTRAINT "TikTokAdvertiser_tiktokConnectionId_fkey";
ALTER TABLE "TikTokAdvertiser" RENAME COLUMN "tiktokConnectionId" TO "adConnectionId";
ALTER INDEX "TikTokAdvertiser_tiktokConnectionId_idx" RENAME TO "TikTokAdvertiser_adConnectionId_idx";
ALTER TABLE "TikTokAdvertiser" ADD CONSTRAINT "TikTokAdvertiser_adConnectionId_fkey" FOREIGN KEY ("adConnectionId") REFERENCES "AdConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TikTokCatalog" DROP CONSTRAINT "TikTokCatalog_tiktokConnectionId_fkey";
ALTER TABLE "TikTokCatalog" RENAME COLUMN "tiktokConnectionId" TO "adConnectionId";
ALTER INDEX "TikTokCatalog_tiktokConnectionId_idx" RENAME TO "TikTokCatalog_adConnectionId_idx";
ALTER TABLE "TikTokCatalog" ADD CONSTRAINT "TikTokCatalog_adConnectionId_fkey" FOREIGN KEY ("adConnectionId") REFERENCES "AdConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "GoogleAdsCustomer" DROP CONSTRAINT "GoogleAdsCustomer_googleAdsConnectionId_fkey";
ALTER TABLE "GoogleAdsCustomer" RENAME COLUMN "googleAdsConnectionId" TO "adConnectionId";
ALTER INDEX "GoogleAdsCustomer_googleAdsConnectionId_idx" RENAME TO "GoogleAdsCustomer_adConnectionId_idx";
ALTER TABLE "GoogleAdsCustomer" ADD CONSTRAINT "GoogleAdsCustomer_adConnectionId_fkey" FOREIGN KEY ("adConnectionId") REFERENCES "AdConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GoogleAdsSyncCheckpoint" DROP CONSTRAINT "GoogleAdsSyncCheckpoint_googleAdsConnectionId_fkey";
ALTER TABLE "GoogleAdsSyncCheckpoint" RENAME COLUMN "googleAdsConnectionId" TO "adConnectionId";
ALTER INDEX "GoogleAdsSyncCheckpoint_googleAdsConnectionId_customerId_ki_key" RENAME TO "GoogleAdsSyncCheckpoint_adConnectionId_customerId_kind_wind_key";
ALTER INDEX "GoogleAdsSyncCheckpoint_googleAdsConnectionId_kind_customer_idx" RENAME TO "GoogleAdsSyncCheckpoint_adConnectionId_kind_customerId_idx";
ALTER TABLE "GoogleAdsSyncCheckpoint" ADD CONSTRAINT "GoogleAdsSyncCheckpoint_adConnectionId_fkey" FOREIGN KEY ("adConnectionId") REFERENCES "AdConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SyncRun and WebhookDelivery pointed at one nullable column per provider; they now point at one.
ALTER TABLE "SyncRun" DROP CONSTRAINT "SyncRun_metaConnectionId_fkey";
ALTER TABLE "SyncRun" DROP CONSTRAINT "SyncRun_tiktokConnectionId_fkey";
DROP INDEX "SyncRun_metaConnectionId_createdAt_idx";
DROP INDEX "SyncRun_tiktokConnectionId_createdAt_idx";
ALTER TABLE "SyncRun" ADD COLUMN "adConnectionId" UUID;
UPDATE "SyncRun" SET "adConnectionId" = COALESCE("metaConnectionId", "tiktokConnectionId");
ALTER TABLE "SyncRun" DROP COLUMN "metaConnectionId", DROP COLUMN "tiktokConnectionId";
CREATE INDEX "SyncRun_adConnectionId_createdAt_idx" ON "SyncRun"("adConnectionId", "createdAt");
ALTER TABLE "SyncRun" ADD CONSTRAINT "SyncRun_adConnectionId_fkey" FOREIGN KEY ("adConnectionId") REFERENCES "AdConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "WebhookDelivery" DROP CONSTRAINT "WebhookDelivery_metaConnectionId_fkey";
ALTER TABLE "WebhookDelivery" DROP CONSTRAINT "WebhookDelivery_tiktokConnectionId_fkey";
DROP INDEX "WebhookDelivery_metaConnectionId_idx";
DROP INDEX "WebhookDelivery_tiktokConnectionId_receivedAt_idx";
ALTER TABLE "WebhookDelivery" ADD COLUMN "adConnectionId" UUID;
UPDATE "WebhookDelivery" SET "adConnectionId" = COALESCE("metaConnectionId", "tiktokConnectionId");
ALTER TABLE "WebhookDelivery" DROP COLUMN "metaConnectionId", DROP COLUMN "tiktokConnectionId";
CREATE INDEX "WebhookDelivery_adConnectionId_receivedAt_idx" ON "WebhookDelivery"("adConnectionId", "receivedAt");
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_adConnectionId_fkey" FOREIGN KEY ("adConnectionId") REFERENCES "AdConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

DROP TABLE "GoogleAdsConnection";
DROP TABLE "MetaConnection";
DROP TABLE "TikTokConnection";
