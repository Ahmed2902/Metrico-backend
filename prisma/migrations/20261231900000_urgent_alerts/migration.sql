-- CreateEnum
CREATE TYPE "UrgentAlertType" AS ENUM ('SPEND_NO_ORDERS', 'AD_FUNDS', 'REFUSALS', 'GUARDRAIL');

-- CreateEnum
CREATE TYPE "UrgentAlertStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'EXPIRED');

-- CreateTable
CREATE TABLE "UrgentAlertSettings" (
    "storeId" UUID NOT NULL,
    "adsNoOrders" BOOLEAN NOT NULL DEFAULT true,
    "adFunds" BOOLEAN NOT NULL DEFAULT true,
    "refusals" BOOLEAN NOT NULL DEFAULT true,
    "guardrails" BOOLEAN NOT NULL DEFAULT true,
    "quietFromHour" INTEGER NOT NULL DEFAULT 23,
    "quietToHour" INTEGER NOT NULL DEFAULT 8,
    "updatedByUserId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UrgentAlertSettings_pkey" PRIMARY KEY ("storeId")
);

-- CreateTable
CREATE TABLE "UrgentAlert" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "type" "UrgentAlertType" NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "screen" TEXT NOT NULL,
    "status" "UrgentAlertStatus" NOT NULL DEFAULT 'PENDING',
    "claimedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UrgentAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UrgentAlert_storeId_status_idx" ON "UrgentAlert"("storeId", "status");

-- CreateIndex
CREATE INDEX "UrgentAlert_storeId_createdAt_idx" ON "UrgentAlert"("storeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UrgentAlert_storeId_dedupeKey_key" ON "UrgentAlert"("storeId", "dedupeKey");

-- AddForeignKey
ALTER TABLE "UrgentAlertSettings" ADD CONSTRAINT "UrgentAlertSettings_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UrgentAlert" ADD CONSTRAINT "UrgentAlert_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hours are 0 to 23.
ALTER TABLE "UrgentAlertSettings" ADD CONSTRAINT "UrgentAlertSettings_quiet_hours_check" CHECK ("quietFromHour" BETWEEN 0 AND 23 AND "quietToHour" BETWEEN 0 AND 23);

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['UrgentAlertSettings', 'UrgentAlert'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
