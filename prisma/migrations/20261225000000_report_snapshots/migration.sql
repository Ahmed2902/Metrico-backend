-- CreateEnum
CREATE TYPE "ReportCompleteness" AS ENUM ('COMPLETE', 'PARTIAL');

-- CreateTable
CREATE TABLE "ReportSnapshot" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "periodFrom" DATE NOT NULL,
    "periodTo" DATE NOT NULL,
    "timezone" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "supersedesId" UUID,
    "correctionReason" TEXT,
    "completeness" "ReportCompleteness" NOT NULL,
    "missing" JSONB NOT NULL,
    "sources" JSONB NOT NULL,
    "content" JSONB NOT NULL,
    "courierMode" TEXT NOT NULL,
    "versions" JSONB NOT NULL,
    "contractVersion" INTEGER NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReportSnapshot_storeId_createdAt_idx" ON "ReportSnapshot"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "ReportSnapshot_supersedesId_idx" ON "ReportSnapshot"("supersedesId");

-- CreateIndex
CREATE UNIQUE INDEX "ReportSnapshot_storeId_type_periodFrom_periodTo_version_key" ON "ReportSnapshot"("storeId", "type", "periodFrom", "periodTo", "version");

-- AddForeignKey
ALTER TABLE "ReportSnapshot" ADD CONSTRAINT "ReportSnapshot_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportSnapshot" ADD CONSTRAINT "ReportSnapshot_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "ReportSnapshot"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- A period runs forwards, a version starts at 1 and a correction is always a later version that names what it replaces.
ALTER TABLE "ReportSnapshot" ADD CONSTRAINT "ReportSnapshot_period_check" CHECK ("periodFrom" <= "periodTo");
ALTER TABLE "ReportSnapshot" ADD CONSTRAINT "ReportSnapshot_version_check" CHECK ("version" >= 1 AND (("version" = 1) = ("supersedesId" IS NULL)));

-- A snapshot never changes. UPDATE is always rejected. DELETE is rejected too, except inside the privacy purge,
-- which opens its transaction with `SET LOCAL metrico.privacy_purge = 'on'`.
CREATE FUNCTION "report_snapshot_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% is immutable: create a correction instead', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' AND COALESCE(current_setting('metrico.privacy_purge', true), '') <> 'on' THEN
    RAISE EXCEPTION '% is immutable: rows can only be deleted by the privacy purge', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "ReportSnapshot_immutable" BEFORE UPDATE OR DELETE ON "ReportSnapshot"
  FOR EACH ROW EXECUTE FUNCTION "report_snapshot_immutable"();

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ReportSnapshot'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
