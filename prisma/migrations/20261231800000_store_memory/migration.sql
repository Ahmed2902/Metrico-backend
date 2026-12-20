-- CreateEnum
CREATE TYPE "StoreMemoryKind" AS ENUM ('FACT', 'PREFERENCE', 'DECISION', 'OUTCOME', 'NOTE');

-- CreateEnum
CREATE TYPE "StoreMemorySource" AS ENUM ('USER', 'AI');

-- CreateTable
CREATE TABLE "StoreMemory" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "kind" "StoreMemoryKind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "source" "StoreMemorySource" NOT NULL,
    "sourceClient" TEXT,
    "createdByUserId" UUID,
    "relatedType" TEXT,
    "relatedId" TEXT,
    "relatedLabel" TEXT,
    "occurredOn" DATE,
    "followUpOn" DATE,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreMemory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreMemory_storeId_archivedAt_createdAt_idx" ON "StoreMemory"("storeId", "archivedAt", "createdAt");

-- CreateIndex
CREATE INDEX "StoreMemory_storeId_kind_idx" ON "StoreMemory"("storeId", "kind");

-- AddForeignKey
ALTER TABLE "StoreMemory" ADD CONSTRAINT "StoreMemory_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['StoreMemory'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
