-- Simplifies the Meta beta access gate to the owner-driven flow: one table, one row per store,
-- status changed by hand in SQL. Replaces the operator API and the audit trail from 20261203000000.
BEGIN;

DROP TABLE "MetaBetaAccessAudit";

DROP INDEX IF EXISTS "MetaBetaAccessRequest_one_active_per_store";
DROP INDEX IF EXISTS "MetaBetaAccessRequest_storeId_createdAt_idx";
ALTER TABLE "MetaBetaAccessRequest" DROP CONSTRAINT IF EXISTS "MetaBetaAccessRequest_status_check";
ALTER TABLE "MetaBetaAccessRequest" DROP CONSTRAINT IF EXISTS "MetaBetaAccessRequest_kind_check";

-- Old pending/ended requests hold an encrypted identifier the owner can no longer act on, so they go.
-- A store already ACCEPTED keeps its access. At most one row per store survives (the newest).
DELETE FROM "MetaBetaAccessRequest" WHERE "status" NOT IN ('ACCEPTED');
DELETE FROM "MetaBetaAccessRequest" a
  USING "MetaBetaAccessRequest" b
  WHERE a."storeId" = b."storeId" AND a."createdAt" < b."createdAt";

ALTER TABLE "MetaBetaAccessRequest"
  ADD COLUMN "facebookId" TEXT,
  DROP COLUMN "identifierKind",
  DROP COLUMN "identifierCiphertext",
  DROP COLUMN "operatorReason",
  DROP COLUMN "identifierPurgedAt";

ALTER TABLE "MetaBetaAccessRequest"
  ADD CONSTRAINT "MetaBetaAccessRequest_status_check" CHECK ("status" IN ('PENDING','ACCEPTED','DECLINED'));

CREATE UNIQUE INDEX "MetaBetaAccessRequest_storeId_key" ON "MetaBetaAccessRequest"("storeId");

COMMIT;
