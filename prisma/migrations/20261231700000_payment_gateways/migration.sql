-- AHM-269: generic payment-gateway layer (Paymob, Kashier). Verified gateway events matched to Shopify orders.
CREATE TYPE "PaymentGatewayProvider" AS ENUM ('PAYMOB', 'KASHIER');

CREATE TABLE "PaymentGatewayConnection" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "provider" "PaymentGatewayProvider" NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "credentialCiphertext" TEXT NOT NULL,
    "webhookToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentGatewayConnection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PaymentGatewayTransaction" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "provider" "PaymentGatewayProvider" NOT NULL,
    "providerTransactionId" TEXT NOT NULL,
    "merchantOrderRef" TEXT,
    "status" VARCHAR(16) NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "amount" DECIMAL(20,6),
    "currencyCode" VARCHAR(3),
    "feeAmount" DECIMAL(20,6),
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "matchStatus" VARCHAR(12) NOT NULL,
    "orderId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentGatewayTransaction_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentGatewayConnection_webhookToken_key" ON "PaymentGatewayConnection"("webhookToken");
CREATE UNIQUE INDEX "PaymentGatewayConnection_storeId_provider_key" ON "PaymentGatewayConnection"("storeId", "provider");
CREATE UNIQUE INDEX "PaymentGatewayTransaction_storeId_provider_providerTransact_key" ON "PaymentGatewayTransaction"("storeId", "provider", "providerTransactionId");
CREATE INDEX "PaymentGatewayTransaction_storeId_orderId_idx" ON "PaymentGatewayTransaction"("storeId", "orderId");
CREATE INDEX "PaymentGatewayTransaction_storeId_occurredAt_idx" ON "PaymentGatewayTransaction"("storeId", "occurredAt");

ALTER TABLE "PaymentGatewayConnection" ADD CONSTRAINT "PaymentGatewayConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentGatewayTransaction" ADD CONSTRAINT "PaymentGatewayTransaction_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentGatewayTransaction" ADD CONSTRAINT "PaymentGatewayTransaction_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "PaymentGatewayConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['PaymentGatewayConnection', 'PaymentGatewayTransaction'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
