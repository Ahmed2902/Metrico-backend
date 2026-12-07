-- Lead time, safety buffer and supplier (AHM-198). Store defaults extend the existing inventory planning settings on Store.
ALTER TABLE "Store"
ADD COLUMN "inventorySafetyBufferDays" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN "inventoryDefaultSupplier" TEXT;

ALTER TABLE "Store"
ADD CONSTRAINT "Store_inventorySafetyBufferDays_check" CHECK ("inventorySafetyBufferDays" >= 0 AND "inventorySafetyBufferDays" <= 365),
ADD CONSTRAINT "Store_inventoryDefaultSupplier_check" CHECK ("inventoryDefaultSupplier" IS NULL OR char_length("inventoryDefaultSupplier") BETWEEN 1 AND 120);

-- CreateEnum
CREATE TYPE "InventoryPlanningScope" AS ENUM ('STORE', 'PRODUCT', 'VARIANT');

-- CreateTable
CREATE TABLE "InventoryPlanningOverride" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "productId" UUID,
    "variantId" UUID,
    "leadTimeDays" INTEGER,
    "safetyBufferDays" INTEGER,
    "supplierName" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryPlanningOverride_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InventoryPlanningOverride_one_target_check" CHECK (("productId" IS NULL) <> ("variantId" IS NULL)),
    CONSTRAINT "InventoryPlanningOverride_lead_time_check" CHECK ("leadTimeDays" IS NULL OR ("leadTimeDays" >= 0 AND "leadTimeDays" <= 365)),
    CONSTRAINT "InventoryPlanningOverride_safety_buffer_check" CHECK ("safetyBufferDays" IS NULL OR ("safetyBufferDays" >= 0 AND "safetyBufferDays" <= 365)),
    CONSTRAINT "InventoryPlanningOverride_supplier_check" CHECK ("supplierName" IS NULL OR char_length("supplierName") BETWEEN 1 AND 120)
);

-- CreateTable
CREATE TABLE "InventoryPlanningHistory" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "scope" "InventoryPlanningScope" NOT NULL,
    "productId" UUID,
    "variantId" UUID,
    "before" JSONB,
    "after" JSONB,
    "changedByUserId" TEXT,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryPlanningHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InventoryPlanningOverride_storeId_productId_key" ON "InventoryPlanningOverride"("storeId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryPlanningOverride_storeId_variantId_key" ON "InventoryPlanningOverride"("storeId", "variantId");

-- CreateIndex
CREATE INDEX "InventoryPlanningHistory_storeId_changedAt_idx" ON "InventoryPlanningHistory"("storeId", "changedAt");

-- AddForeignKey
ALTER TABLE "InventoryPlanningOverride" ADD CONSTRAINT "InventoryPlanningOverride_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryPlanningOverride" ADD CONSTRAINT "InventoryPlanningOverride_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryPlanningOverride" ADD CONSTRAINT "InventoryPlanningOverride_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryPlanningHistory" ADD CONSTRAINT "InventoryPlanningHistory_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['InventoryPlanningOverride', 'InventoryPlanningHistory'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
