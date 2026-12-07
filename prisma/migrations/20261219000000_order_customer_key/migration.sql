-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "customerKey" VARCHAR(64);

-- CreateIndex
CREATE INDEX "Order_storeId_customerKey_shopifyCreatedAt_idx" ON "Order"("storeId", "customerKey", "shopifyCreatedAt");
