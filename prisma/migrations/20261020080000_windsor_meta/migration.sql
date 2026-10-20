BEGIN;

-- CreateTable
CREATE TABLE "WindsorMetaConnection" (
    "storeId" UUID NOT NULL,
    "revision" UUID NOT NULL,
    "authorizationTokenCiphertext" TEXT,
    "authorizationTokenHash" VARCHAR(64),
    "authorizationExpiresAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "authorizedAt" TIMESTAMP(3),
    "accounts" JSONB NOT NULL DEFAULT '[]',
    "accountId" VARCHAR(40),
    "reportingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "nextSyncAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syncLeaseUntil" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "lastError" VARCHAR(400),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WindsorMetaConnection_pkey" PRIMARY KEY ("storeId")
);

-- CreateTable
CREATE TABLE "WindsorMetaFact" (
    "storeId" UUID NOT NULL,
    "accountId" VARCHAR(40) NOT NULL,
    "level" VARCHAR(7) NOT NULL,
    "entityId" VARCHAR(40) NOT NULL,
    "reportDate" DATE NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "metrics" JSONB NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WindsorMetaFact_pkey" PRIMARY KEY ("storeId","accountId","level","entityId","reportDate")
);

-- CreateIndex
CREATE UNIQUE INDEX "WindsorMetaConnection_authorizationTokenHash_key" ON "WindsorMetaConnection"("authorizationTokenHash");

-- CreateIndex
CREATE INDEX "WindsorMetaConnection_reportingEnabled_nextSyncAt_idx" ON "WindsorMetaConnection"("reportingEnabled", "nextSyncAt");

-- CreateIndex
CREATE INDEX "WindsorMetaFact_storeId_reportDate_idx" ON "WindsorMetaFact"("storeId", "reportDate");

-- AddForeignKey
ALTER TABLE "WindsorMetaConnection" ADD CONSTRAINT "WindsorMetaConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WindsorMetaFact" ADD CONSTRAINT "WindsorMetaFact_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WindsorMetaConnection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WindsorMetaFact" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "WindsorMetaConnection", "WindsorMetaFact" FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON "WindsorMetaConnection", "WindsorMetaFact" FROM anon; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON "WindsorMetaConnection", "WindsorMetaFact" FROM authenticated; END IF;
END $$;
CREATE FUNCTION windsor_meta_revoke_on_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR NEW."status" <> 'ACTIVE' THEN
  UPDATE "WindsorMetaConnection" SET "revision"=gen_random_uuid(),"authorizationTokenCiphertext"=NULL,"authorizationTokenHash"=NULL,"authorizationExpiresAt"=NULL,"authorizedAt"=NULL,"accountId"=NULL,"accounts"='[]'::jsonb,"reportingEnabled"=false,"syncLeaseUntil"=NULL,"updatedAt"=CURRENT_TIMESTAMP WHERE "storeId"=OLD."storeId";
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER windsor_meta_disconnect AFTER UPDATE OF "status" OR DELETE ON "ShopifyConnection" FOR EACH ROW EXECUTE FUNCTION windsor_meta_revoke_on_disconnect();
REVOKE ALL ON FUNCTION windsor_meta_revoke_on_disconnect() FROM PUBLIC;
COMMIT;
