-- Sales without the tax inside prices (docs/SALES_WITHOUT_TAX.md). Every stored row was worked out with the tax in, which is what
-- the default says. Constant defaults are stored in the catalogue, so this does not rewrite the table.
ALTER TABLE "OrderLineEconomics"
  ADD COLUMN "withoutTax" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "taxNotRead" BOOLEAN NOT NULL DEFAULT FALSE;

-- The same work as for `order-discount-net` when either switch of the line rule moves: cached answers and the commerce
-- evaluation of the store are dropped, and the rebuild of its profit rows is due now. A row that keeps its key and its state
-- (a second "on") changes nothing.
CREATE OR REPLACE FUNCTION order_discount_net_switched() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE target_store UUID := CASE WHEN TG_OP = 'DELETE' THEN OLD."storeId" ELSE NEW."storeId" END;
  was TEXT := NULL; is_now TEXT := NULL;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD."enabled" AND OLD."key" IN ('order-discount-net', 'sales-without-tax') THEN was := OLD."key"; END IF;
  IF TG_OP <> 'DELETE' AND NEW."enabled" AND NEW."key" IN ('order-discount-net', 'sales-without-tax') THEN is_now := NEW."key"; END IF;
  -- A deleted store takes its flags with it: nothing is left to invalidate.
  IF was IS NOT DISTINCT FROM is_now OR NOT EXISTS (SELECT 1 FROM "Store" WHERE "id" = target_store) THEN RETURN NULL; END IF;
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
