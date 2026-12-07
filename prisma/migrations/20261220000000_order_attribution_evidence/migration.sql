-- CreateTable
CREATE TABLE "OrderAttributionEvidence" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "source" VARCHAR(24) NOT NULL DEFAULT 'METRICO_FIRST_PARTY',
    "model" VARCHAR(40) NOT NULL,
    "modelVersion" INTEGER NOT NULL,
    "lookbackDays" INTEGER NOT NULL,
    "reason" VARCHAR(20) NOT NULL,
    "orderPlacedAt" TIMESTAMP(3) NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" VARCHAR(16) NOT NULL,
    "channel" VARCHAR(32),
    "provider" VARCHAR(32),
    "paid" BOOLEAN,
    "basis" VARCHAR(32),
    "touchCount" INTEGER NOT NULL,
    "winningIndex" INTEGER,
    "touches" JSONB NOT NULL,
    "inputHash" VARCHAR(64) NOT NULL,
    "supersededAt" TIMESTAMP(3),

    CONSTRAINT "OrderAttributionEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrderAttributionEvidence_orderId_version_key" ON "OrderAttributionEvidence"("orderId", "version");

-- CreateIndex
CREATE INDEX "OrderAttributionEvidence_storeId_orderId_supersededAt_idx" ON "OrderAttributionEvidence"("storeId", "orderId", "supersededAt");

-- CreateIndex
CREATE INDEX "OrderAttributionEvidence_storeId_channel_computedAt_idx" ON "OrderAttributionEvidence"("storeId", "channel", "computedAt");

-- AddForeignKey
ALTER TABLE "OrderAttributionEvidence" ADD CONSTRAINT "OrderAttributionEvidence_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderAttributionEvidence" ADD CONSTRAINT "OrderAttributionEvidence_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['OrderAttributionEvidence'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
