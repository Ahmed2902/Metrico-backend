-- CreateEnum
CREATE TYPE "ReportLinkEvent" AS ENUM ('VIEWED', 'EXPIRED', 'REVOKED');

-- CreateTable
CREATE TABLE "ReportPublicLink" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdByUserId" UUID,
    "revokedByUserId" UUID,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "lastViewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportPublicLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportLinkAccess" (
    "id" UUID NOT NULL,
    "linkId" UUID NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "event" "ReportLinkEvent" NOT NULL,
    "country" VARCHAR(2),

    CONSTRAINT "ReportLinkAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReportPublicLink_tokenHash_key" ON "ReportPublicLink"("tokenHash");

-- CreateIndex
CREATE INDEX "ReportPublicLink_storeId_reportId_idx" ON "ReportPublicLink"("storeId", "reportId");

-- CreateIndex
CREATE INDEX "ReportLinkAccess_linkId_occurredAt_idx" ON "ReportLinkAccess"("linkId", "occurredAt");

-- AddForeignKey
ALTER TABLE "ReportPublicLink" ADD CONSTRAINT "ReportPublicLink_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportPublicLink" ADD CONSTRAINT "ReportPublicLink_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "ReportSnapshot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportLinkAccess" ADD CONSTRAINT "ReportLinkAccess_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ReportPublicLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ReportLinkAccess" ADD CONSTRAINT "ReportLinkAccess_country_check" CHECK ("country" IS NULL OR "country" ~ '^[A-Z]{2}$');
ALTER TABLE "ReportPublicLink" ADD CONSTRAINT "ReportPublicLink_expiry_check" CHECK ("expiresAt" IS NULL OR "expiresAt" > "createdAt");

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ReportPublicLink', 'ReportLinkAccess'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
