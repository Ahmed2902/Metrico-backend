BEGIN;
CREATE TABLE "FxRate" (
  "id" UUID NOT NULL,
  "source" TEXT NOT NULL,
  "base" TEXT NOT NULL,
  "quote" TEXT NOT NULL,
  "rateDate" DATE NOT NULL,
  "rate" DECIMAL(38,18) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "publishedAt" TIMESTAMP(3),
  "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FxRate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FxRate_source_base_quote_rateDate_version_key" ON "FxRate"("source", "base", "quote", "rateDate", "version");
CREATE INDEX "FxRate_base_quote_rateDate_idx" ON "FxRate"("base", "quote", "rateDate");

CREATE TABLE "UsageBudgetEntry" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "budgetDay" DATE NOT NULL,
  "bytes" BIGINT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'PROVIDER_READ',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UsageBudgetEntry_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "UsageBudgetEntry_storeId_budgetDay_idx" ON "UsageBudgetEntry"("storeId", "budgetDay");
ALTER TABLE "UsageBudgetEntry" ADD CONSTRAINT "UsageBudgetEntry_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "StoreFeatureFlag" (
  "storeId" UUID NOT NULL,
  "key" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedByUserId" TEXT,
  CONSTRAINT "StoreFeatureFlag_pkey" PRIMARY KEY ("storeId", "key")
);
ALTER TABLE "StoreFeatureFlag" ADD CONSTRAINT "StoreFeatureFlag_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "StoreFeatureFlagAudit" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "key" TEXT NOT NULL,
  "previous" BOOLEAN,
  "next" BOOLEAN NOT NULL,
  "actorUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StoreFeatureFlagAudit_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StoreFeatureFlagAudit_storeId_createdAt_idx" ON "StoreFeatureFlagAudit"("storeId", "createdAt");
ALTER TABLE "StoreFeatureFlagAudit" ADD CONSTRAINT "StoreFeatureFlagAudit_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only data: no browser policies are created.
ALTER TABLE "FxRate" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "FxRate" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "FxRate" FROM authenticated; END IF;
END $$;
ALTER TABLE "UsageBudgetEntry" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "UsageBudgetEntry" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "UsageBudgetEntry" FROM authenticated; END IF;
END $$;
ALTER TABLE "StoreFeatureFlag" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "StoreFeatureFlag" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "StoreFeatureFlag" FROM authenticated; END IF;
END $$;
ALTER TABLE "StoreFeatureFlagAudit" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "StoreFeatureFlagAudit" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "StoreFeatureFlagAudit" FROM authenticated; END IF;
END $$;
COMMIT;
