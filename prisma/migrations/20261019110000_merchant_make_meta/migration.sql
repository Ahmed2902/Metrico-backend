BEGIN;
CREATE TABLE "MakeMetaConnection" (
 "storeId" UUID PRIMARY KEY REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "revision" UUID NOT NULL,
 "zone" VARCHAR(3) NOT NULL CHECK ("zone" IN ('eu1','eu2','us1','us2')),
 "teamId" INTEGER NOT NULL CHECK ("teamId">0),
 "apiTokenCiphertext" TEXT,
 "insightsScenarioId" INTEGER,
 "capiScenarioId" INTEGER,
 "accountId" VARCHAR(40), "pixelId" VARCHAR(40),
 "verifiedAt" TIMESTAMP(3), "capiTestedAt" TIMESTAMP(3),
 "reportingEnabled" BOOLEAN NOT NULL DEFAULT false, "capiEnabled" BOOLEAN NOT NULL DEFAULT false,
 "funnelEvents" BOOLEAN NOT NULL DEFAULT false,
 "dailyEventLimit" INTEGER NOT NULL DEFAULT 100 CHECK ("dailyEventLimit" BETWEEN 1 AND 10000),
 "nextSyncAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "syncLeaseUntil" TIMESTAMP(3), "lastSyncAt" TIMESTAMP(3), "lastError" VARCHAR(400),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "MakeMetaConnection_zone_insightsScenarioId_key" ON "MakeMetaConnection"("zone","insightsScenarioId");
CREATE UNIQUE INDEX "MakeMetaConnection_zone_capiScenarioId_key" ON "MakeMetaConnection"("zone","capiScenarioId");
CREATE INDEX "MakeMetaConnection_reportingEnabled_nextSyncAt_idx" ON "MakeMetaConnection"("reportingEnabled","nextSyncAt");
CREATE TABLE "MakeMetaFact" (
 "storeId" UUID NOT NULL REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "accountId" VARCHAR(40) NOT NULL, "level" VARCHAR(7) NOT NULL CHECK ("level" IN ('account','ad')),
 "entityId" VARCHAR(40) NOT NULL, "reportDate" DATE NOT NULL, "currency" VARCHAR(3) NOT NULL,
 "metrics" JSONB NOT NULL, "observedAt" TIMESTAMP(3) NOT NULL,
 PRIMARY KEY("storeId","accountId","level","entityId","reportDate")
);
CREATE INDEX "MakeMetaFact_storeId_reportDate_idx" ON "MakeMetaFact"("storeId","reportDate");
CREATE TABLE "MakeMetaBudget" (
 "storeId" UUID NOT NULL REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "day" DATE NOT NULL, "insightsAttempts" INTEGER NOT NULL DEFAULT 0, "capiAttempts" INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY("storeId","day")
);
ALTER TABLE "MakeMetaConnection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MakeMetaFact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MakeMetaBudget" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "MakeMetaConnection", "MakeMetaFact", "MakeMetaBudget" FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON "MakeMetaConnection", "MakeMetaFact", "MakeMetaBudget" FROM anon; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON "MakeMetaConnection", "MakeMetaFact", "MakeMetaBudget" FROM authenticated; END IF;
END $$;
CREATE FUNCTION make_meta_revoke_on_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR NEW."status" <> 'ACTIVE' THEN
  UPDATE "MakeMetaConnection" SET "apiTokenCiphertext"=NULL,"verifiedAt"=NULL,"capiTestedAt"=NULL,"capiEnabled"=false,"reportingEnabled"=false,"updatedAt"=CURRENT_TIMESTAMP WHERE "storeId"=OLD."storeId";
  UPDATE "ConversionDestination" SET "status"='DISABLED',"updatedAt"=CURRENT_TIMESTAMP WHERE "storeId"=OLD."storeId" AND "configJson"->>'authSource'='MAKE_CONNECTION';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER make_meta_disconnect AFTER UPDATE OF "status" OR DELETE ON "ShopifyConnection" FOR EACH ROW EXECUTE FUNCTION make_meta_revoke_on_disconnect();
REVOKE ALL ON FUNCTION make_meta_revoke_on_disconnect() FROM PUBLIC;
COMMIT;
