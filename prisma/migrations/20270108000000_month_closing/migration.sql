-- A month of the profit and loss that the merchant closed, with its figures as they were (AHM-330, docs/MONTH_CLOSING.md).
-- Additive only. A row is never changed but for the three columns that say it was opened again.
CREATE TABLE "MonthClosing" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "figures" JSONB NOT NULL,
    "acceptedMissing" BOOLEAN NOT NULL,
    "closedByUserId" UUID,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopenedByUserId" UUID,
    "reopenedAt" TIMESTAMP(3),
    "reopenReason" TEXT,

    CONSTRAINT "MonthClosing_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MonthClosing_storeId_month_version_key" ON "MonthClosing"("storeId", "month", "version");
ALTER TABLE "MonthClosing" ADD CONSTRAINT "MonthClosing_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MonthClosing" ADD CONSTRAINT "MonthClosing_month_check" CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "MonthClosing" ADD CONSTRAINT "MonthClosing_reopened_check" CHECK (("reopenedAt" IS NULL) = ("reopenReason" IS NULL));
-- At most one closing of a month is in force. An exclusion constraint and not a partial unique index: Prisma reads partial
-- indexes from the database and the drift check would ask to drop it.
ALTER TABLE "MonthClosing" ADD CONSTRAINT "MonthClosing_in_force_excl" EXCLUDE USING btree ("storeId" WITH =, "month" WITH =) WHERE ("reopenedAt" IS NULL);

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "MonthClosing" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "MonthClosing" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "MonthClosing" FROM authenticated; END IF;
END $$;
