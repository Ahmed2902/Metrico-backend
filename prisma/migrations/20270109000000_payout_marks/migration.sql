-- "Paid up to" days for a courier or payment company, entered by the merchant (AHM-330, docs/WHO_OWES_WHAT.md). Additive only.
CREATE TABLE "PayoutMark" (
    "storeId" UUID NOT NULL,
    "party" TEXT NOT NULL,
    "paidUpTo" TEXT NOT NULL,
    "updatedByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutMark_pkey" PRIMARY KEY ("storeId", "party")
);
ALTER TABLE "PayoutMark" ADD CONSTRAINT "PayoutMark_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PayoutMark" ADD CONSTRAINT "PayoutMark_paidUpTo_check" CHECK ("paidUpTo" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$');

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "PayoutMark" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "PayoutMark" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "PayoutMark" FROM authenticated; END IF;
END $$;
