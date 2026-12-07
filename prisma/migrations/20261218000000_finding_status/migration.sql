-- CreateEnum
CREATE TYPE "FindingUserStatus" AS ENUM ('NEW', 'SEEN', 'DONE', 'DISMISSED', 'SNOOZED');

-- CreateEnum
CREATE TYPE "FindingDismissReason" AS ENUM ('NOT_RELEVANT', 'ALREADY_HANDLED', 'DISAGREE', 'OTHER');

-- AlterTable
ALTER TABLE "Finding" ADD COLUMN     "dismissReason" "FindingDismissReason",
ADD COLUMN     "snoozedUntil" TIMESTAMP(3),
ADD COLUMN     "statusChangedAt" TIMESTAMP(3),
ADD COLUMN     "statusChangedByUserId" TEXT,
ADD COLUMN     "statusNote" VARCHAR(300),
ADD COLUMN     "userStatus" "FindingUserStatus" NOT NULL DEFAULT 'NEW';

-- AlterTable
ALTER TABLE "FindingGeneration" ADD COLUMN     "courierPromptDismissedAt" TIMESTAMP(3),
ADD COLUMN     "courierPromptDismissedByUserId" TEXT;

-- CreateTable
CREATE TABLE "FindingStatusEvent" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "findingId" UUID NOT NULL,
    "fromStatus" "FindingUserStatus" NOT NULL,
    "toStatus" "FindingUserStatus" NOT NULL,
    "reason" "FindingDismissReason",
    "note" VARCHAR(300),
    "snoozedUntil" TIMESTAMP(3),
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FindingStatusEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FindingStatusEvent_storeId_findingId_createdAt_idx" ON "FindingStatusEvent"("storeId", "findingId", "createdAt");

-- AddForeignKey
ALTER TABLE "FindingStatusEvent" ADD CONSTRAINT "FindingStatusEvent_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "Finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['FindingStatusEvent'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
