BEGIN;
CREATE TABLE "CommerceEvaluation" (
  "storeId" UUID NOT NULL REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "days" INTEGER NOT NULL,
  "generation" INTEGER NOT NULL DEFAULT 0,
  "snapshot" JSONB,
  "nextRefreshAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "claimedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("storeId", "days")
);
CREATE INDEX "CommerceEvaluation_nextRefreshAt_claimedAt_idx" ON "CommerceEvaluation"("nextRefreshAt", "claimedAt");
CREATE TABLE "CommerceBrief" (
  "id" UUID NOT NULL PRIMARY KEY,
  "storeId" UUID NOT NULL REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "week" VARCHAR(10) NOT NULL,
  "snapshot" JSONB NOT NULL,
  "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "CommerceBrief_storeId_week_key" ON "CommerceBrief"("storeId", "week");
CREATE INDEX "CommerceBrief_storeId_generatedAt_idx" ON "CommerceBrief"("storeId", "generatedAt");

UPDATE "MetaConnection" SET "status" = 'DISCONNECTED', "accessTokenCiphertext" = '', "selectedAdAccountIds" = '{}', "selectedCatalogIds" = '{}';
UPDATE "TikTokConnection" SET "status" = 'DISCONNECTED', "accessTokenCiphertext" = '', "refreshTokenCiphertext" = NULL, "selectedAdvertiserIds" = '{}', "selectedCatalogIds" = '{}';

UPDATE "GoogleAdsConnection" SET "status" = 'DISCONNECTED', "accessTokenCiphertext" = '', "refreshTokenCiphertext" = '', "selectedCustomerIds" = '{}';
UPDATE "ConversionDestination" SET "status" = 'DISABLED', "accessTokenCiphertext" = NULL, "configJson" = NULL;
UPDATE "ConversionDelivery" SET "status" = 'SKIPPED', "reasonCode" = 'ADVERTISING_RETIRED', "testCodeCiphertext" = NULL WHERE "status" IN ('PENDING', 'PROCESSING', 'RETRY');

CREATE FUNCTION invalidate_commerce_evaluation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_store UUID; record_json JSONB;
BEGIN
  IF TG_OP = 'DELETE' THEN record_json := to_jsonb(OLD); ELSE record_json := to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME = 'Store' THEN
    target_store := (record_json->>'id')::uuid;
  ELSIF TG_TABLE_NAME IN ('Order', 'Product', 'ProductVariant', 'InventoryItem', 'Location', 'ShopifyConnection') THEN
    target_store := (record_json->>'storeId')::uuid;
  ELSIF TG_TABLE_NAME = 'OrderLineItem' THEN
    SELECT "storeId" INTO target_store FROM "Order" WHERE "id" = (record_json->>'orderId')::uuid;
  ELSIF TG_TABLE_NAME = 'Refund' THEN
    SELECT "storeId" INTO target_store FROM "Order" WHERE "id" = (record_json->>'orderId')::uuid;
  ELSIF TG_TABLE_NAME = 'RefundLineItem' THEN
    SELECT o."storeId" INTO target_store FROM "Order" o JOIN "OrderLineItem" li ON li."orderId" = o."id" WHERE li."id" = (record_json->>'orderLineItemId')::uuid;
  ELSIF TG_TABLE_NAME IN ('InventoryLevelCurrent', 'InventorySnapshot') THEN
    SELECT "storeId" INTO target_store FROM "InventoryItem" WHERE "id" = (record_json->>'inventoryItemId')::uuid;
  END IF;
  UPDATE "CommerceEvaluation" SET "generation" = "generation" + 1, "nextRefreshAt" = CURRENT_TIMESTAMP, "snapshot" = NULL WHERE "storeId" = target_store;
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'Order' THEN
    DELETE FROM "CommerceBrief" WHERE "storeId" = target_store;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER commerce_orders_dirty AFTER INSERT OR UPDATE OR DELETE ON "Order" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_lines_dirty AFTER INSERT OR UPDATE OR DELETE ON "OrderLineItem" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_refunds_dirty AFTER INSERT OR UPDATE OR DELETE ON "Refund" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_refund_lines_dirty AFTER INSERT OR UPDATE OR DELETE ON "RefundLineItem" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_products_dirty AFTER INSERT OR UPDATE OR DELETE ON "Product" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_locations_dirty AFTER INSERT OR UPDATE OR DELETE ON "Location" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_store_currency_timezone_dirty AFTER UPDATE OF "currencyCode", "ianaTimezone" ON "Store" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_variants_dirty AFTER INSERT OR UPDATE OR DELETE ON "ProductVariant" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_inventory_items_dirty AFTER INSERT OR UPDATE OR DELETE ON "InventoryItem" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_inventory_dirty AFTER INSERT OR UPDATE OR DELETE ON "InventoryLevelCurrent" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_inventory_history_dirty AFTER INSERT OR UPDATE OR DELETE ON "InventorySnapshot" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
CREATE TRIGGER commerce_connection_dirty AFTER INSERT OR UPDATE OR DELETE ON "ShopifyConnection" FOR EACH ROW EXECUTE FUNCTION invalidate_commerce_evaluation();
ALTER TABLE "CommerceEvaluation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CommerceBrief" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "CommerceEvaluation", "CommerceBrief" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "CommerceEvaluation", "CommerceBrief" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "CommerceEvaluation", "CommerceBrief" FROM authenticated;
  END IF;
END $$;
COMMIT;
