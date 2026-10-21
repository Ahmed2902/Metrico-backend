-- CreateTable
CREATE TABLE "windsor_meta_ads" (
    "account_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "ad_id" TEXT NOT NULL,
    "account_name" TEXT,
    "account_currency" TEXT NOT NULL,
    "campaign_id" TEXT,
    "campaign" TEXT,
    "adset_id" TEXT,
    "adset_name" TEXT,
    "ad_name" TEXT,
    "url_tags" TEXT,
    "spend" DECIMAL(30,9),
    "impressions" DECIMAL(30,9),
    "clicks" DECIMAL(30,9),
    "actions_offsite_conversion_fb_pixel_purchase" DECIMAL(30,9),
    "action_values_offsite_conversion_fb_pixel_purchase" DECIMAL(30,9),
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "windsor_meta_ads_pkey" PRIMARY KEY ("account_id","date","ad_id")
);

-- Preserve historical snapshots, but stop the retired application importer.
UPDATE "WindsorMetaConnection" SET "reportingEnabled"=false, "syncLeaseUntil"=NULL;

ALTER TABLE "windsor_meta_ads" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "windsor_meta_ads" FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON TABLE "windsor_meta_ads" FROM %I',r);
    END IF;
  END LOOP;
END $$;

ALTER TABLE "windsor_meta_ads"
 ADD CONSTRAINT "windsor_meta_ads_account_id_check" CHECK (account_id ~ '^[0-9]{1,30}$'),
 ADD CONSTRAINT "windsor_meta_ads_ad_id_check" CHECK (ad_id ~ '^[0-9]{1,30}$'),
 ADD CONSTRAINT "windsor_meta_ads_currency_check" CHECK (account_currency ~ '^[A-Z]{3}$'),
 ADD CONSTRAINT "windsor_meta_ads_metrics_check" CHECK (
   (spend IS NULL OR spend >= 0) AND
   (impressions IS NULL OR impressions >= 0) AND
   (clicks IS NULL OR clicks >= 0) AND
   (actions_offsite_conversion_fb_pixel_purchase IS NULL OR actions_offsite_conversion_fb_pixel_purchase >= 0) AND
   (action_values_offsite_conversion_fb_pixel_purchase IS NULL OR action_values_offsite_conversion_fb_pixel_purchase >= 0)
 );

CREATE FUNCTION windsor_meta_destination_received() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  NEW.account_id := regexp_replace(NEW.account_id, '^act_', '');
  NEW.received_at := statement_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION windsor_meta_destination_received() FROM PUBLIC;
CREATE TRIGGER windsor_meta_destination_received BEFORE INSERT OR UPDATE
 ON "windsor_meta_ads" FOR EACH ROW EXECUTE FUNCTION windsor_meta_destination_received();
