-- AHM-254: did the advice work. One row per CUT, SCALE or RESTOCK decision marked Done, with the numbers read then
-- and the numbers read after the review date.
CREATE TYPE "FindingOutcomeVerdict" AS ENUM ('PENDING', 'WORKED', 'DID_NOT_WORK', 'INCONCLUSIVE');

CREATE TABLE "FindingOutcome" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "findingId" UUID NOT NULL,
  "action" VARCHAR(20) NOT NULL,
  "targetType" VARCHAR(40) NOT NULL,
  "targetId" VARCHAR(200),
  "targetName" VARCHAR(200),
  "doneOn" DATE NOT NULL,
  "windowDays" INTEGER NOT NULL,
  "reviewOn" DATE NOT NULL,
  "doneAt" TIMESTAMP(3) NOT NULL,
  "baseline" JSONB NOT NULL,
  "result" JSONB,
  "verdict" "FindingOutcomeVerdict" NOT NULL DEFAULT 'PENDING',
  "summary" VARCHAR(500),
  "note" VARCHAR(300),
  "measuredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FindingOutcome_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FindingOutcome_storeId_findingId_doneAt_idx" ON "FindingOutcome"("storeId", "findingId", "doneAt");
CREATE INDEX "FindingOutcome_verdict_reviewOn_idx" ON "FindingOutcome"("verdict", "reviewOn");
CREATE INDEX "FindingOutcome_storeId_targetType_targetId_doneAt_idx" ON "FindingOutcome"("storeId", "targetType", "targetId", "doneAt");

ALTER TABLE "FindingOutcome" ADD CONSTRAINT "FindingOutcome_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FindingOutcome" ADD CONSTRAINT "FindingOutcome_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "Finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['FindingOutcome'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;

