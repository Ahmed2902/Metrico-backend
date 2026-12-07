-- CreateEnum
CREATE TYPE "FindingArea" AS ENUM ('ADS', 'PRODUCTS', 'MONEY', 'DELIVERY', 'CUSTOMERS', 'DATA_QUALITY');

-- CreateEnum
CREATE TYPE "FindingStatus" AS ENUM ('ACTIVE', 'CLEARED');

-- CreateTable
CREATE TABLE "Finding" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "ruleId" VARCHAR(120) NOT NULL,
    "area" "FindingArea" NOT NULL,
    "subjectType" VARCHAR(40) NOT NULL,
    "subjectId" VARCHAR(200) NOT NULL DEFAULT '',
    "status" "FindingStatus" NOT NULL DEFAULT 'ACTIVE',
    "payload" JSONB NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "clearedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Finding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FindingGeneration" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'IDLE',
    "nextDailyAt" TIMESTAMP(3),
    "requestedAt" TIMESTAMP(3),
    "retryAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "claimToken" VARCHAR(64),
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(300),
    "lastStartedAt" TIMESTAMP(3),
    "lastSucceededAt" TIMESTAMP(3),
    "lastFindingCount" INTEGER NOT NULL DEFAULT 0,
    "lastUnregisteredRules" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FindingGeneration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Finding_storeId_status_area_idx" ON "Finding"("storeId", "status", "area");

-- CreateIndex
CREATE INDEX "Finding_storeId_lastSeenAt_idx" ON "Finding"("storeId", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "Finding_storeId_key_key" ON "Finding"("storeId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "FindingGeneration_storeId_key" ON "FindingGeneration"("storeId");

-- CreateIndex
CREATE INDEX "FindingGeneration_nextDailyAt_idx" ON "FindingGeneration"("nextDailyAt");

-- CreateIndex
CREATE INDEX "FindingGeneration_requestedAt_idx" ON "FindingGeneration"("requestedAt");

-- AddForeignKey
ALTER TABLE "Finding" ADD CONSTRAINT "Finding_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FindingGeneration" ADD CONSTRAINT "FindingGeneration_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Finding', 'FindingGeneration'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;

-- A finished sync asks for a recompute of that store's findings, two minutes later so a burst of syncs
-- causes one run. This lives in the database, like the other source-change signals, so no sync code has
-- to know about the Advisor. Failed syncs do not ask: nothing new was learned.
CREATE OR REPLACE FUNCTION request_finding_recompute() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_store UUID; due TIMESTAMPTZ := CURRENT_TIMESTAMP + INTERVAL '2 minutes';
BEGIN
  SELECT "storeId" INTO target_store FROM "ShopifyConnection" WHERE id = NEW."shopifyConnectionId";
  IF target_store IS NULL THEN
    SELECT "storeId" INTO target_store FROM "AdConnection" WHERE id = NEW."adConnectionId";
  END IF;
  IF target_store IS NULL THEN RETURN NULL; END IF;
  INSERT INTO "FindingGeneration" (id, "storeId", "requestedAt", "updatedAt")
    VALUES (gen_random_uuid(), target_store, due AT TIME ZONE 'UTC', CURRENT_TIMESTAMP)
    ON CONFLICT ("storeId") DO UPDATE SET "requestedAt" = EXCLUDED."requestedAt";
  PERFORM metrico_schedule_work('findings', due);
  RETURN NULL;
END;
$$;

CREATE TRIGGER sync_run_requests_finding_recompute AFTER UPDATE OF status ON "SyncRun"
  FOR EACH ROW WHEN (NEW.status IN ('SUCCEEDED', 'PARTIAL') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION request_finding_recompute();
