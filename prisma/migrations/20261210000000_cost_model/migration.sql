-- CreateEnum
CREATE TYPE "CostCategory" AS ENUM ('COGS', 'SHIPPING', 'PAYMENT_FEES', 'MARKETING', 'OPERATIONS', 'OTHER');

-- CreateEnum
CREATE TYPE "CostBasis" AS ENUM ('PER_UNIT', 'PER_ORDER', 'PERCENT_OF_REVENUE');

-- CreateEnum
CREATE TYPE "CostScopeType" AS ENUM ('ALL_PRODUCTS', 'COLLECTION', 'PRODUCT', 'VARIANT');

-- CreateEnum
CREATE TYPE "CogsOverrideScope" AS ENUM ('PRODUCT', 'VARIANT');

-- CreateTable
CREATE TABLE "CogsOverride" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "scopeType" "CogsOverrideScope" NOT NULL,
    "scopeId" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "note" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CogsOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CostItem" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "itemKey" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "category" "CostCategory" NOT NULL,
    "basis" "CostBasis" NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT,
    "scopeType" "CostScopeType" NOT NULL DEFAULT 'ALL_PRODUCTS',
    "scopeId" UUID,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "notes" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CostItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CogsOverride_storeId_scopeType_scopeId_effectiveFrom_idx" ON "CogsOverride"("storeId", "scopeType", "scopeId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "CostItem_storeId_category_effectiveFrom_idx" ON "CostItem"("storeId", "category", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "CostItem_storeId_itemKey_version_key" ON "CostItem"("storeId", "itemKey", "version");

-- AddForeignKey
ALTER TABLE "CogsOverride" ADD CONSTRAINT "CogsOverride_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CostItem" ADD CONSTRAINT "CostItem_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['CogsOverride', 'CostItem'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
