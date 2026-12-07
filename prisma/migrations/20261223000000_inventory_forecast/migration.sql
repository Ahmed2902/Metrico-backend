-- Daily stock-out and reorder forecast per variant, kept for trend and findings (AHM-199).

-- CreateEnum
CREATE TYPE "InventoryForecastState" AS ENUM ('FORECAST', 'OUT_OF_STOCK', 'NO_DEMAND', 'NOT_ENOUGH_HISTORY', 'NO_FORECAST');

-- CreateTable
CREATE TABLE "InventoryForecastSnapshot" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "state" "InventoryForecastState" NOT NULL,
    "status" TEXT,
    "available" INTEGER,
    "incoming" INTEGER,
    "unitsPerDay" DECIMAL(12,4),
    "daysOfCover" DECIMAL(10,1),
    "reorderPoint" INTEGER,
    "stockOutDate" DATE,
    "reorderDate" DATE,
    "leadTimeDays" INTEGER NOT NULL,
    "safetyBufferDays" INTEGER NOT NULL,
    "confidence" TEXT,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryForecastSnapshot_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InventoryForecastSnapshot_status_check" CHECK ("status" IS NULL OR "status" IN ('REORDER_NOW', 'REORDER_SOON', 'OK')),
    CONSTRAINT "InventoryForecastSnapshot_confidence_check" CHECK ("confidence" IS NULL OR "confidence" IN ('HIGH', 'MEDIUM', 'LOW'))
);

-- CreateIndex
CREATE UNIQUE INDEX "InventoryForecastSnapshot_storeId_variantId_date_key" ON "InventoryForecastSnapshot"("storeId", "variantId", "date");

-- CreateIndex
CREATE INDEX "InventoryForecastSnapshot_storeId_date_idx" ON "InventoryForecastSnapshot"("storeId", "date");

-- AddForeignKey
ALTER TABLE "InventoryForecastSnapshot" ADD CONSTRAINT "InventoryForecastSnapshot_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryForecastSnapshot" ADD CONSTRAINT "InventoryForecastSnapshot_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "InventoryForecastSnapshot" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "InventoryForecastSnapshot" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "InventoryForecastSnapshot" FROM authenticated; END IF;
END $$;
