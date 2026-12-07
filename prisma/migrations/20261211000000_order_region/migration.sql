-- CreateEnum
CREATE TYPE "OrderRegionStatus" AS ENUM ('MATCHED', 'COUNTRY_ONLY', 'UNKNOWN');

-- CreateTable
CREATE TABLE "OrderRegion" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "status" "OrderRegionStatus" NOT NULL,
    "method" TEXT NOT NULL,
    "countryCode" TEXT,
    "regionKey" TEXT,
    "rawProvince" TEXT,
    "rawProvinceCode" TEXT,
    "rawCity" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "OrderRegion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrderRegion_orderId_key" ON "OrderRegion"("orderId");

-- CreateIndex
CREATE INDEX "OrderRegion_storeId_regionKey_idx" ON "OrderRegion"("storeId", "regionKey");

-- AddForeignKey
ALTER TABLE "OrderRegion" ADD CONSTRAINT "OrderRegion_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderRegion" ADD CONSTRAINT "OrderRegion_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['OrderRegion'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
