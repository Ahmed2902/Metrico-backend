-- The VAT an ad platform adds to its bill, as the merchant said it (docs/VAT.md). No row: not said. The platforms' reports give spend without it.
CREATE TABLE "AdBillVat" (
    "storeId" UUID NOT NULL,
    "provider" "AdvertisingProvider" NOT NULL,
    "percent" DECIMAL(5,2) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdBillVat_pkey" PRIMARY KEY ("storeId", "provider")
);
ALTER TABLE "AdBillVat" ADD CONSTRAINT "AdBillVat_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AdBillVat" ADD CONSTRAINT "AdBillVat_percent_check" CHECK ("percent" >= 0 AND "percent" <= 100);

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "AdBillVat" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "AdBillVat" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "AdBillVat" FROM authenticated; END IF;
END $$;

-- An ads invoice entered by hand is about that platform, so its VAT is never counted twice.
UPDATE "VatInvoice" SET "covers" = CASE WHEN "name" ILIKE '%tiktok%' THEN 'TIKTOK' WHEN "name" ILIKE '%google%' THEN 'GOOGLE_ADS' ELSE 'META' END
  WHERE "covers" IS NULL AND "name" ~* '(tiktok|google ads|\mmeta\M|facebook|instagram)';
