-- Line value after all discounts (docs/ORDER_DISCOUNTS.md). No existing row is corrected here: every store starts with the
-- switch off, and every stored row was worked out with the earlier rule, which is what the default says.
-- A constant default is stored in the catalogue, so this does not rewrite the table.
ALTER TABLE "OrderLineEconomics" ADD COLUMN "discountNet" BOOLEAN NOT NULL DEFAULT FALSE;

-- What must happen with the switch itself, whoever flips it (the API or SQL): cached answers and the commerce evaluation of
-- that store are dropped, and the rebuild of its profit rows is due now. The rows themselves are not touched: a row whose
-- "discountNet" differs from the switch is not current, so it is hidden from the same moment and the sweep rebuilds it.
CREATE FUNCTION order_discount_net_switched() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE target_store UUID := CASE WHEN TG_OP = 'DELETE' THEN OLD."storeId" ELSE NEW."storeId" END;
  was BOOLEAN := FALSE; is_now BOOLEAN := FALSE;
BEGIN
  IF TG_OP <> 'INSERT' THEN was := OLD."key" = 'order-discount-net' AND OLD."enabled"; END IF;
  IF TG_OP <> 'DELETE' THEN is_now := NEW."key" = 'order-discount-net' AND NEW."enabled"; END IF;
  -- A deleted store takes its flags with it: nothing is left to invalidate.
  IF was = is_now OR NOT EXISTS (SELECT 1 FROM "Store" WHERE "id" = target_store) THEN RETURN NULL; END IF;
  INSERT INTO "StoreDataRevision" ("storeId", revision) VALUES (target_store, 1)
    ON CONFLICT ("storeId") DO UPDATE SET revision = "StoreDataRevision".revision + 1;
  DELETE FROM "AnalyticsReadCache" WHERE "storeId" = target_store;
  UPDATE "CommerceEvaluation" SET generation = generation + 1, "nextRefreshAt" = CURRENT_TIMESTAMP, snapshot = NULL
    WHERE "storeId" = target_store;
  PERFORM metrico_schedule_work('productEconomics', CURRENT_TIMESTAMP);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION order_discount_net_switched() FROM PUBLIC;
CREATE TRIGGER order_discount_net_switched AFTER INSERT OR UPDATE OR DELETE ON "StoreFeatureFlag"
  FOR EACH ROW EXECUTE FUNCTION order_discount_net_switched();
