-- CreateEnum
CREATE TYPE "BusinessBrainSectionKey" AS ENUM ('BRAND_VOICE', 'GOALS', 'RULES', 'NOTES', 'SEASONALITY', 'COMPETITORS', 'AD_POLICY', 'PERSONAS', 'PRODUCT_FACTS');

-- CreateTable
CREATE TABLE "BusinessBrainSection" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "section" "BusinessBrainSectionKey" NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BusinessBrainSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusinessBrainHistory" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "section" "BusinessBrainSectionKey" NOT NULL,
    "version" INTEGER NOT NULL,
    "value" JSONB NOT NULL,
    "previousValue" JSONB,
    "changedByUserId" TEXT,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BusinessBrainHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BusinessBrainSection_storeId_section_key" ON "BusinessBrainSection"("storeId", "section");

-- CreateIndex
CREATE INDEX "BusinessBrainHistory_storeId_changedAt_idx" ON "BusinessBrainHistory"("storeId", "changedAt");

-- CreateIndex
CREATE UNIQUE INDEX "BusinessBrainHistory_storeId_section_version_key" ON "BusinessBrainHistory"("storeId", "section", "version");

-- AddForeignKey
ALTER TABLE "BusinessBrainSection" ADD CONSTRAINT "BusinessBrainSection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessBrainHistory" ADD CONSTRAINT "BusinessBrainHistory_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['BusinessBrainSection', 'BusinessBrainHistory'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
