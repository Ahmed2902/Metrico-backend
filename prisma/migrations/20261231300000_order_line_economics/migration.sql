-- AHM-241: one row per sold order line with its net revenue and net COGS from the canonical per-line economics.
-- Product-level profit sums these rows, so it matches the Money statement and never replays the cost resolver per read.
CREATE TABLE "OrderLineEconomics" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "orderId" UUID NOT NULL,
  "orderLineItemId" UUID NOT NULL,
  "productId" UUID,
  "variantId" UUID,
  "orderedAt" TIMESTAMP(3) NOT NULL,
  "currency" TEXT NOT NULL,
  "unitsSold" INTEGER NOT NULL,
  "unitsRefunded" INTEGER NOT NULL,
  "unitsReversed" INTEGER NOT NULL,
  "revenueNet" DECIMAL(20,6),
  "cogsNet" DECIMAL(20,6),
  "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderLineEconomics_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProductEconomicsState" (
  "storeId" UUID NOT NULL,
  "costsChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "costsAffectedFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductEconomicsState_pkey" PRIMARY KEY ("storeId")
);

CREATE UNIQUE INDEX "OrderLineEconomics_orderLineItemId_key" ON "OrderLineEconomics"("orderLineItemId");
CREATE INDEX "OrderLineEconomics_storeId_orderedAt_idx" ON "OrderLineEconomics"("storeId", "orderedAt");
CREATE INDEX "OrderLineEconomics_storeId_productId_orderedAt_idx" ON "OrderLineEconomics"("storeId", "productId", "orderedAt");
CREATE INDEX "OrderLineEconomics_orderId_idx" ON "OrderLineEconomics"("orderId");

ALTER TABLE "OrderLineEconomics" ADD CONSTRAINT "OrderLineEconomics_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderLineEconomics" ADD CONSTRAINT "OrderLineEconomics_orderLineItemId_fkey" FOREIGN KEY ("orderLineItemId") REFERENCES "OrderLineItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductEconomicsState" ADD CONSTRAINT "ProductEconomicsState_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['OrderLineEconomics', 'ProductEconomicsState'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;

-- A new or changed order, line or refund needs its rows (re)built. One signal per statement, due in 30 seconds so a
-- sync batch is rebuilt once. The signal only carries a task name; the sweep finds what is stale.
CREATE FUNCTION schedule_product_economics() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM metrico_schedule_work('productEconomics', CURRENT_TIMESTAMP + INTERVAL '30 seconds');
  RETURN NULL;
END;
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Order', 'OrderLineItem', 'Refund', 'RefundLineItem'] LOOP
    EXECUTE format('CREATE TRIGGER product_economics_signal_ins AFTER INSERT ON %I FOR EACH STATEMENT EXECUTE FUNCTION schedule_product_economics()', t);
    EXECUTE format('CREATE TRIGGER product_economics_signal_upd AFTER UPDATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION schedule_product_economics()', t);
  END LOOP;
END $$;
