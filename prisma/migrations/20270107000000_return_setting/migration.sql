-- The store's statement that returned items count as back in stock unless marked as lost (AHM-328, docs/RETURN_DEFAULT.md).
-- One row per store; no row means off.
CREATE TABLE "ReturnSetting" (
    "storeId" UUID NOT NULL,
    "backInStockUnlessLost" BOOLEAN NOT NULL DEFAULT FALSE,
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReturnSetting_pkey" PRIMARY KEY ("storeId")
);
ALTER TABLE "ReturnSetting" ADD CONSTRAINT "ReturnSetting_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "ReturnSetting" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "ReturnSetting" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "ReturnSetting" FROM authenticated; END IF;
END $$;
