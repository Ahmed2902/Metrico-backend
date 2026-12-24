-- Price history per Shopify variant, recorded by the database so that every write path is covered.
--
-- Rollout: additive. Creating the triggers and foreign keys takes a short lock on "ProductVariant", and the foreign keys one on
-- "Store" too (writes wait, reads do not).
-- Rights: the triggers run with the rights of whoever writes the variant, not of their owner. The runtime database role therefore
-- needs INSERT on both new tables (and SELECT, which the reads need as well); without it a catalogue write that adds a store's variants or changes a price fails.
-- Recovery: drop the two triggers to stop recording (catalogue writes are then exactly as before); the tables can stay.
--   DROP TRIGGER IF EXISTS variant_price_changed ON "ProductVariant";
--   DROP TRIGGER IF EXISTS variant_price_recording_started ON "ProductVariant";

-- CreateTable
CREATE TABLE "VariantPriceChange" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "oldPrice" DECIMAL(20,6) NOT NULL,
    "newPrice" DECIMAL(20,6) NOT NULL,
    "currency" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VariantPriceChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VariantPriceRecording" (
    "storeId" UUID NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VariantPriceRecording_pkey" PRIMARY KEY ("storeId")
);

-- CreateIndex
CREATE UNIQUE INDEX "VariantPriceChange_variantId_changedAt_oldPrice_newPrice_key" ON "VariantPriceChange"("variantId", "changedAt", "oldPrice", "newPrice");

-- CreateIndex
CREATE INDEX "VariantPriceChange_storeId_changedAt_idx" ON "VariantPriceChange"("storeId", "changedAt");

-- AddForeignKey
ALTER TABLE "VariantPriceChange" ADD CONSTRAINT "VariantPriceChange_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantPriceChange" ADD CONSTRAINT "VariantPriceChange_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantPriceRecording" ADD CONSTRAINT "VariantPriceRecording_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "VariantPriceChange" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "VariantPriceRecording" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "VariantPriceChange", "VariantPriceRecording" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "VariantPriceChange", "VariantPriceRecording" FROM authenticated; END IF;
END $$;

-- One changed price. The trigger's WHEN clause has already checked that it is a real change, so this only writes the row.
-- It runs inside the catalogue write: every value it needs is NOT NULL on its source row, and a replay is ignored.
CREATE FUNCTION record_variant_price_change() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO "VariantPriceChange" ("id", "storeId", "variantId", "oldPrice", "newPrice", "currency", "changedAt", "recordedAt")
  SELECT
    gen_random_uuid(), NEW."storeId", NEW."id", OLD."price", NEW."price", store."currencyCode",
    LEAST(COALESCE(NEW."shopifyUpdatedAt", CURRENT_TIMESTAMP AT TIME ZONE 'UTC'), CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
  FROM "Store" store
  WHERE store."id" = NEW."storeId"
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION record_variant_price_change() FROM PUBLIC;

-- Prices are numeric, so 49.9 and 49.900000 are the same price. A price that was or becomes unknown is not a change, a
-- variant coming back from deletion counts as first sight, and data older than the stored row is never a change.
CREATE TRIGGER variant_price_changed
AFTER UPDATE OF "price" ON "ProductVariant"
FOR EACH ROW
WHEN (
  OLD."price" IS NOT NULL
  AND NEW."price" IS NOT NULL
  AND OLD."price" <> NEW."price"
  AND OLD."deletedAt" IS NULL
  AND (OLD."shopifyUpdatedAt" IS NULL OR NEW."shopifyUpdatedAt" IS NULL OR NEW."shopifyUpdatedAt" >= OLD."shopifyUpdatedAt")
)
EXECUTE FUNCTION record_variant_price_change();

-- A store's recording starts with its first variant. Once per statement, over the inserted rows only.
CREATE FUNCTION start_variant_price_recording() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO "VariantPriceRecording" ("storeId", "startedAt")
  SELECT DISTINCT inserted."storeId", CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
  FROM inserted_variants inserted
  ON CONFLICT ("storeId") DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION start_variant_price_recording() FROM PUBLIC;

CREATE TRIGGER variant_price_recording_started
AFTER INSERT ON "ProductVariant"
REFERENCING NEW TABLE AS inserted_variants
FOR EACH STATEMENT
EXECUTE FUNCTION start_variant_price_recording();

-- Stores that already have variants: recording starts now.
INSERT INTO "VariantPriceRecording" ("storeId", "startedAt")
SELECT DISTINCT variant."storeId", CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
FROM "ProductVariant" variant
ON CONFLICT ("storeId") DO NOTHING;
