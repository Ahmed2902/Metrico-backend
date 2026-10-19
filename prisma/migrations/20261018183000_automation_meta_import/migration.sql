BEGIN;
CREATE TABLE "AutomationMetaConnection" (
  "storeId" UUID NOT NULL,
  "tokenHash" VARCHAR(64),
  "tokenHint" VARCHAR(6),
  "lastCheckedAt" TIMESTAMP(3),
  "lastReceivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AutomationMetaConnection_pkey" PRIMARY KEY ("storeId"),
  CONSTRAINT "AutomationMetaConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AutomationMetaConnection_tokenHash_key" ON "AutomationMetaConnection"("tokenHash");
CREATE TABLE "AutomationMetaDaily" (
  "storeId" UUID NOT NULL,
  "accountId" VARCHAR(40) NOT NULL,
  "reportDate" DATE NOT NULL,
  "accountName" VARCHAR(200) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "spend" DECIMAL(20,6) NOT NULL,
  "impressions" BIGINT NOT NULL,
  "clicks" BIGINT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AutomationMetaDaily_pkey" PRIMARY KEY ("storeId","accountId","reportDate"),
  CONSTRAINT "AutomationMetaDaily_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AutomationMetaDaily_nonnegative" CHECK ("spend" >= 0 AND "impressions" >= 0 AND "clicks" >= 0)
);
CREATE INDEX "AutomationMetaDaily_storeId_receivedAt_idx" ON "AutomationMetaDaily"("storeId","receivedAt");
ALTER TABLE "AutomationMetaConnection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AutomationMetaDaily" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "AutomationMetaConnection", "AutomationMetaDaily" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON TABLE "AutomationMetaConnection", "AutomationMetaDaily" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON TABLE "AutomationMetaConnection", "AutomationMetaDaily" FROM authenticated;
  END IF;
END $$;
-- Uninstallation/disconnection must revoke the automation key too. Reinstallation does not
-- silently authorize a workflow from the previous installation.
CREATE FUNCTION automation_meta_revoke_on_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    UPDATE "AutomationMetaConnection" SET "tokenHash"=NULL,"tokenHint"=NULL,"updatedAt"=CURRENT_TIMESTAMP WHERE "storeId"=OLD."storeId";
    RETURN OLD;
  END IF;
  IF NEW."status" <> 'ACTIVE' THEN
    UPDATE "AutomationMetaConnection" SET "tokenHash"=NULL,"tokenHint"=NULL,"updatedAt"=CURRENT_TIMESTAMP WHERE "storeId"=NEW."storeId";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER automation_meta_disconnect AFTER UPDATE OF "status" OR DELETE ON "ShopifyConnection" FOR EACH ROW EXECUTE FUNCTION automation_meta_revoke_on_disconnect();
REVOKE ALL ON FUNCTION automation_meta_revoke_on_disconnect() FROM PUBLIC;
COMMIT;
