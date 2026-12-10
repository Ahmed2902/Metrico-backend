-- AHM-238 (11.8): setup steps a merchant skipped, per store.
CREATE TABLE "SetupStepSkip" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "step" TEXT NOT NULL,
  "skippedByUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SetupStepSkip_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SetupStepSkip_storeId_step_key" ON "SetupStepSkip"("storeId", "step");

ALTER TABLE "SetupStepSkip" ADD CONSTRAINT "SetupStepSkip_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['SetupStepSkip'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
