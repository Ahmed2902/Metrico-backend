-- Stock that was lost or damaged: a cost of its day, and no payment (docs/STOCK_LOSSES.md).
CREATE TYPE "StockLossReason" AS ENUM ('LOST', 'DAMAGED');
CREATE TABLE "StockLoss" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "clientRequestId" UUID,
    "date" TEXT NOT NULL,
    "variantId" UUID NOT NULL,
    "units" INTEGER NOT NULL,
    "reason" "StockLossReason" NOT NULL,
    "unitCost" DECIMAL(20,6) NOT NULL,
    "costTyped" BOOLEAN NOT NULL DEFAULT false,
    "currencyCode" TEXT NOT NULL,
    "notes" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedByUserId" TEXT,

    CONSTRAINT "StockLoss_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StockLoss_units_check" CHECK ("units" > 0),
    CONSTRAINT "StockLoss_unitCost_check" CHECK ("unitCost" >= 0)
);
CREATE UNIQUE INDEX "StockLoss_storeId_clientRequestId_key" ON "StockLoss"("storeId", "clientRequestId");
CREATE INDEX "StockLoss_storeId_date_idx" ON "StockLoss"("storeId", "date");
CREATE INDEX "StockLoss_variantId_idx" ON "StockLoss"("variantId");
ALTER TABLE "StockLoss" ADD CONSTRAINT "StockLoss_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockLoss" ADD CONSTRAINT "StockLoss_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "StockLoss" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "StockLoss" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "StockLoss" FROM authenticated; END IF;
END $$;
