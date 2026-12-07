
-- CreateEnum
CREATE TYPE "ShippingCostSource" AS ENUM ('COURIER', 'SHOPIFY_SHIPPING_CHARGE', 'MERCHANT_RULE');

-- CreateTable
CREATE TABLE "ShippingCostSetting" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "source" "ShippingCostSource" NOT NULL,
    "defaultAmount" DECIMAL(20,6),
    "currencyCode" TEXT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShippingCostSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShippingCostRegionRate" (
    "id" UUID NOT NULL,
    "settingId" UUID NOT NULL,
    "regionKey" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,

    CONSTRAINT "ShippingCostRegionRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShippingCostSetting_storeId_effectiveFrom_idx" ON "ShippingCostSetting"("storeId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "ShippingCostRegionRate_settingId_regionKey_key" ON "ShippingCostRegionRate"("settingId", "regionKey");

-- AddForeignKey
ALTER TABLE "ShippingCostSetting" ADD CONSTRAINT "ShippingCostSetting_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingCostRegionRate" ADD CONSTRAINT "ShippingCostRegionRate_settingId_fkey" FOREIGN KEY ("settingId") REFERENCES "ShippingCostSetting"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ShippingCostSetting', 'ShippingCostRegionRate'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
