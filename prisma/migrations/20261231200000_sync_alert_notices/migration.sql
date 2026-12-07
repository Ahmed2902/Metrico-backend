-- AHM-229 (11.5): remember which sync alert emails have gone out, so each condition is sent once a day.
CREATE TABLE "SyncAlertNotice" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "condition" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SyncAlertNotice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SyncAlertNotice_storeId_provider_condition_day_key" ON "SyncAlertNotice"("storeId", "provider", "condition", "day");
CREATE INDEX "SyncAlertNotice_day_idx" ON "SyncAlertNotice"("day");

ALTER TABLE "SyncAlertNotice" ADD CONSTRAINT "SyncAlertNotice_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['SyncAlertNotice'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
