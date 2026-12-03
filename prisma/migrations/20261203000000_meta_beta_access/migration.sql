-- AHM-141: temporary Meta Tester access requests. Not applied to any database by this change.
BEGIN;

CREATE TABLE "MetaBetaAccessRequest" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "requestedByUserId" UUID,
  "identifierKind" TEXT NOT NULL,
  "identifierCiphertext" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "consentAt" TIMESTAMP(3) NOT NULL,
  "operatorReason" TEXT,
  "identifierPurgedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MetaBetaAccessRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MetaBetaAccessRequest_status_check"
    CHECK ("status" IN ('PENDING','INVITATION_SENT','ACCEPTED','DECLINED_BLOCKED','WITHDRAWN','EXPIRED')),
  CONSTRAINT "MetaBetaAccessRequest_kind_check" CHECK ("identifierKind" IN ('EMAIL','FACEBOOK_USER_ID'))
);

CREATE TABLE "MetaBetaAccessAudit" (
  "id" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "fromStatus" TEXT,
  "toStatus" TEXT NOT NULL,
  "actorKind" TEXT NOT NULL,
  "actorUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MetaBetaAccessAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MetaBetaAccessRequest_status_createdAt_idx" ON "MetaBetaAccessRequest"("status", "createdAt");
CREATE INDEX "MetaBetaAccessRequest_storeId_createdAt_idx" ON "MetaBetaAccessRequest"("storeId", "createdAt");
CREATE INDEX "MetaBetaAccessAudit_requestId_createdAt_idx" ON "MetaBetaAccessAudit"("requestId", "createdAt");

-- One request that still needs action per store; submitting again updates it instead of adding a row.
CREATE UNIQUE INDEX "MetaBetaAccessRequest_one_active_per_store"
  ON "MetaBetaAccessRequest"("storeId")
  WHERE "status" IN ('PENDING','INVITATION_SENT','ACCEPTED');

ALTER TABLE "MetaBetaAccessRequest" ADD CONSTRAINT "MetaBetaAccessRequest_storeId_fkey"
  FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MetaBetaAccessAudit" ADD CONSTRAINT "MetaBetaAccessAudit_requestId_fkey"
  FOREIGN KEY ("requestId") REFERENCES "MetaBetaAccessRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only data: no browser policies are created.
ALTER TABLE "MetaBetaAccessRequest" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "MetaBetaAccessRequest" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "MetaBetaAccessRequest" FROM authenticated; END IF;
END $$;
ALTER TABLE "MetaBetaAccessAudit" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "MetaBetaAccessAudit" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "MetaBetaAccessAudit" FROM authenticated; END IF;
END $$;
COMMIT;
