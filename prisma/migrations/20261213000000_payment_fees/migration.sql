
-- CreateTable
CREATE TABLE "PaymentFeeRule" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "gatewayKey" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "percent" DECIMAL(9,4) NOT NULL,
    "fixedAmount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveUntil" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentFeeRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderPaymentGateway" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "gatewayKey" TEXT NOT NULL,
    "gatewayName" TEXT NOT NULL,
    "amount" DECIMAL(20,6),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderPaymentGateway_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentFeeActual" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "sourceId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'SHOPIFY_PAYMENTS',
    "feeAmount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentFeeActual_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentFeeRule_storeId_gatewayKey_effectiveFrom_idx" ON "PaymentFeeRule"("storeId", "gatewayKey", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentFeeRule_storeId_gatewayKey_version_key" ON "PaymentFeeRule"("storeId", "gatewayKey", "version");

-- CreateIndex
CREATE INDEX "OrderPaymentGateway_storeId_gatewayKey_idx" ON "OrderPaymentGateway"("storeId", "gatewayKey");

-- CreateIndex
CREATE UNIQUE INDEX "OrderPaymentGateway_orderId_gatewayKey_key" ON "OrderPaymentGateway"("orderId", "gatewayKey");

-- CreateIndex
CREATE INDEX "PaymentFeeActual_orderId_idx" ON "PaymentFeeActual"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentFeeActual_storeId_source_sourceId_key" ON "PaymentFeeActual"("storeId", "source", "sourceId");

-- AddForeignKey
ALTER TABLE "PaymentFeeRule" ADD CONSTRAINT "PaymentFeeRule_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderPaymentGateway" ADD CONSTRAINT "OrderPaymentGateway_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderPaymentGateway" ADD CONSTRAINT "OrderPaymentGateway_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentFeeActual" ADD CONSTRAINT "PaymentFeeActual_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentFeeActual" ADD CONSTRAINT "PaymentFeeActual_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['PaymentFeeRule', 'OrderPaymentGateway', 'PaymentFeeActual'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
