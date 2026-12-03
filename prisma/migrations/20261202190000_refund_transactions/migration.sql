BEGIN;
CREATE TABLE "RefundTransaction" (
  "id" UUID NOT NULL,
  "refundId" UUID NOT NULL,
  "shopifyTransactionId" TEXT NOT NULL,
  "parentShopifyTransactionId" TEXT,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "gateway" TEXT,
  "amount" DECIMAL(20,6),
  "currencyCode" TEXT,
  "presentmentAmount" DECIMAL(20,6),
  "presentmentCurrencyCode" TEXT,
  "shopifyCreatedAt" TIMESTAMP(3),
  "processedAt" TIMESTAMP(3),
  "rawJson" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RefundTransaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RefundTransaction_refundId_shopifyTransactionId_key" ON "RefundTransaction"("refundId", "shopifyTransactionId");
CREATE INDEX "RefundTransaction_refundId_status_idx" ON "RefundTransaction"("refundId", "status");
ALTER TABLE "RefundTransaction" ADD CONSTRAINT "RefundTransaction_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only data: no browser policies are created.
ALTER TABLE "RefundTransaction" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "RefundTransaction" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "RefundTransaction" FROM authenticated; END IF;
END $$;
COMMIT;
