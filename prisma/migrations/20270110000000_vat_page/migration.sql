-- What the VAT page needs (AHM-330, docs/VAT.md). Additive only: nothing said so far stays "not said".
ALTER TABLE "Expense" ADD COLUMN "vatPercent" DECIMAL(5,2);
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_vatPercent_check" CHECK ("vatPercent" >= 0 AND "vatPercent" <= 100);
ALTER TABLE "StockPurchase" ADD COLUMN "vatAmount" DECIMAL(20,6);
ALTER TABLE "StockPurchase" ADD CONSTRAINT "StockPurchase_vatAmount_check" CHECK ("vatAmount" >= 0);

CREATE TABLE "VatInvoice" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "clientRequestId" UUID,
    "date" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "vatAmount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "createdByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedByUserId" UUID,

    CONSTRAINT "VatInvoice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "VatInvoice_storeId_clientRequestId_key" ON "VatInvoice"("storeId", "clientRequestId");
CREATE INDEX "VatInvoice_storeId_voidedAt_date_idx" ON "VatInvoice"("storeId", "voidedAt", "date");
ALTER TABLE "VatInvoice" ADD CONSTRAINT "VatInvoice_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VatInvoice" ADD CONSTRAINT "VatInvoice_date_check" CHECK ("date" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$');
ALTER TABLE "VatInvoice" ADD CONSTRAINT "VatInvoice_vatAmount_check" CHECK ("vatAmount" > 0);

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "VatInvoice" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "VatInvoice" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "VatInvoice" FROM authenticated; END IF;
END $$;
