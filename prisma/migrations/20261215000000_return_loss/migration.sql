
-- CreateEnum
CREATE TYPE "ReturnCondition" AS ENUM ('RECOVERABLE', 'LOST');

-- CreateEnum
CREATE TYPE "ReturnLossSource" AS ENUM ('MERCHANT_ENTERED', 'BOSTA_CHARGE');

-- CreateTable
CREATE TABLE "ReturnInspection" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "condition" "ReturnCondition" NOT NULL,
    "note" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnInspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnLossCost" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "eventId" TEXT NOT NULL,
    "component" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "source" "ReturnLossSource" NOT NULL,
    "reference" TEXT,
    "evidenced" BOOLEAN NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "incurredAt" TIMESTAMP(3),
    "reversesEventId" TEXT,
    "correctsEventId" TEXT,
    "attachedTo" TEXT,
    "allocation" JSONB,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReturnLossCost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReturnInspection_orderId_key" ON "ReturnInspection"("orderId");

-- CreateIndex
CREATE INDEX "ReturnLossCost_orderId_idx" ON "ReturnLossCost"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnLossCost_storeId_eventId_key" ON "ReturnLossCost"("storeId", "eventId");

-- AddForeignKey
ALTER TABLE "ReturnInspection" ADD CONSTRAINT "ReturnInspection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspection" ADD CONSTRAINT "ReturnInspection_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLossCost" ADD CONSTRAINT "ReturnLossCost_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLossCost" ADD CONSTRAINT "ReturnLossCost_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ReturnInspection', 'ReturnLossCost'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
