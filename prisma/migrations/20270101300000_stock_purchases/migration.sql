-- CreateEnum
CREATE TYPE "StockPurchaseStatus" AS ENUM ('PLANNED', 'ORDERED', 'RECEIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SupplierBalanceDue" AS ENUM ('ON_ORDER', 'ON_ARRIVAL', 'DAYS_AFTER_ARRIVAL');

-- CreateEnum
CREATE TYPE "StockPaymentLabel" AS ENUM ('DEPOSIT', 'BALANCE', 'OTHER');

-- CreateTable
CREATE TABLE "SupplierTerms" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "supplierKey" TEXT NOT NULL,
    "supplierName" TEXT NOT NULL,
    "depositPercent" DECIMAL(5,2) NOT NULL,
    "balanceDue" "SupplierBalanceDue" NOT NULL,
    "balanceDays" INTEGER,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplierTerms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockPurchase" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "clientRequestId" UUID,
    "supplierKey" TEXT,
    "supplierName" TEXT,
    "status" "StockPurchaseStatus" NOT NULL,
    "orderDate" TEXT NOT NULL,
    "expectedArrivalDate" TEXT,
    "receivedDate" TEXT,
    "notes" TEXT,
    "currencyCode" TEXT NOT NULL,
    "paymentsDeclined" BOOLEAN NOT NULL DEFAULT false,
    "paymentsLeftOut" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "balanceDueRule" "SupplierBalanceDue",
    "balanceDueDays" INTEGER,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockPurchase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockPurchaseLine" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "purchaseId" UUID NOT NULL,
    "variantId" UUID,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "units" INTEGER NOT NULL,
    "unitCost" DECIMAL(20,6),

    CONSTRAINT "StockPurchaseLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockPurchasePayment" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "purchaseId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" "StockPaymentLabel" NOT NULL,
    "dueDate" TEXT,
    "amount" DECIMAL(20,6) NOT NULL,
    "paidDate" TEXT,
    "fromTerms" BOOLEAN NOT NULL DEFAULT false,
    "dueRule" "SupplierBalanceDue",
    "dueOffsetDays" INTEGER,
    "depositPercent" DECIMAL(5,2),

    CONSTRAINT "StockPurchasePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SupplierTerms_storeId_supplierKey_key" ON "SupplierTerms"("storeId", "supplierKey");

-- CreateIndex
CREATE INDEX "StockPurchase_storeId_status_orderDate_idx" ON "StockPurchase"("storeId", "status", "orderDate");

-- CreateIndex
CREATE UNIQUE INDEX "StockPurchase_id_storeId_key" ON "StockPurchase"("id", "storeId");

-- CreateIndex
CREATE UNIQUE INDEX "StockPurchase_storeId_clientRequestId_key" ON "StockPurchase"("storeId", "clientRequestId");

-- CreateIndex
CREATE INDEX "StockPurchaseLine_purchaseId_position_idx" ON "StockPurchaseLine"("purchaseId", "position");

-- CreateIndex
CREATE INDEX "StockPurchaseLine_storeId_variantId_idx" ON "StockPurchaseLine"("storeId", "variantId");

-- CreateIndex
CREATE INDEX "StockPurchasePayment_purchaseId_position_idx" ON "StockPurchasePayment"("purchaseId", "position");

-- CreateIndex
CREATE INDEX "StockPurchasePayment_storeId_paidDate_dueDate_idx" ON "StockPurchasePayment"("storeId", "paidDate", "dueDate");

-- AddForeignKey
ALTER TABLE "SupplierTerms" ADD CONSTRAINT "SupplierTerms_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockPurchase" ADD CONSTRAINT "StockPurchase_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockPurchaseLine" ADD CONSTRAINT "StockPurchaseLine_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockPurchaseLine" ADD CONSTRAINT "StockPurchaseLine_purchaseId_storeId_fkey" FOREIGN KEY ("purchaseId", "storeId") REFERENCES "StockPurchase"("id", "storeId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockPurchaseLine" ADD CONSTRAINT "StockPurchaseLine_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockPurchasePayment" ADD CONSTRAINT "StockPurchasePayment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockPurchasePayment" ADD CONSTRAINT "StockPurchasePayment_purchaseId_storeId_fkey" FOREIGN KEY ("purchaseId", "storeId") REFERENCES "StockPurchase"("id", "storeId") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['SupplierTerms', 'StockPurchase', 'StockPurchaseLine', 'StockPurchasePayment'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
