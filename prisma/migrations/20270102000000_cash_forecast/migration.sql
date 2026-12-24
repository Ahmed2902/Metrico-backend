-- CreateTable
CREATE TABLE "CashSettings" (
    "storeId" UUID NOT NULL,
    "codPayoutDelayDays" INTEGER,
    "cardPayoutDelayDays" INTEGER,
    "lowCashLevel" DECIMAL(20,6),
    "currencyCode" TEXT NOT NULL,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CashSettings_pkey" PRIMARY KEY ("storeId")
);

-- CreateTable
CREATE TABLE "CashBalance" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "asOfDate" TEXT NOT NULL,
    "note" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashBalance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CashBalance_storeId_asOfDate_createdAt_idx" ON "CashBalance"("storeId", "asOfDate", "createdAt");

-- AddForeignKey
ALTER TABLE "CashSettings" ADD CONSTRAINT "CashSettings_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashBalance" ADD CONSTRAINT "CashBalance_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The same limits the API checks.
ALTER TABLE "CashSettings" ADD CONSTRAINT "CashSettings_payout_delay_check" CHECK ("codPayoutDelayDays" BETWEEN 0 AND 60 AND "cardPayoutDelayDays" BETWEEN 0 AND 60);
ALTER TABLE "CashSettings" ADD CONSTRAINT "CashSettings_lowCashLevel_check" CHECK ("lowCashLevel" >= 0);

-- A saved balance never changes. The function is the audit log's (20261231100000_audit_log): UPDATE is rejected, DELETE is
-- allowed only in the privacy purge or while the store itself is being deleted.
CREATE TRIGGER "CashBalance_immutable" BEFORE UPDATE OR DELETE ON "CashBalance"
  FOR EACH ROW EXECUTE FUNCTION "audit_entry_immutable"();

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['CashSettings', 'CashBalance'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
