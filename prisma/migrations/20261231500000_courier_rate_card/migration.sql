-- AHM-275: the fees the merchant expects the courier to charge, so a charge above them can be flagged.
CREATE TABLE "CourierRateCard" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "deliveryFee" DECIMAL(20,6),
    "returnFee" DECIMAL(20,6),
    "codFlat" DECIMAL(20,6),
    "codPercent" DECIMAL(9,4),
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierRateCard_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CourierRateCardRegion" (
    "id" UUID NOT NULL,
    "cardId" UUID NOT NULL,
    "regionKey" TEXT NOT NULL,
    "deliveryFee" DECIMAL(20,6),
    "returnFee" DECIMAL(20,6),
    "codFlat" DECIMAL(20,6),
    "codPercent" DECIMAL(9,4),

    CONSTRAINT "CourierRateCardRegion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CourierRateCard_storeId_effectiveFrom_idx" ON "CourierRateCard"("storeId", "effectiveFrom");
CREATE UNIQUE INDEX "CourierRateCardRegion_cardId_regionKey_key" ON "CourierRateCardRegion"("cardId", "regionKey");

ALTER TABLE "CourierRateCard" ADD CONSTRAINT "CourierRateCard_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CourierRateCardRegion" ADD CONSTRAINT "CourierRateCardRegion_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "CourierRateCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['CourierRateCard', 'CourierRateCardRegion'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
