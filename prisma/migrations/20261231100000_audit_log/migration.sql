-- AHM-228 (11.4): audit history.
CREATE TABLE "AuditEntry" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "actorKind" TEXT NOT NULL,
  "actorUserId" UUID,
  "actorLabel" TEXT,
  "targetType" TEXT,
  "targetId" TEXT,
  "summary" TEXT NOT NULL,
  "metadata" JSONB,
  "idempotencyKey" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AuditEntry_actorKind_check" CHECK ("actorKind" IN ('USER', 'SYSTEM'))
);

CREATE UNIQUE INDEX "AuditEntry_storeId_idempotencyKey_key" ON "AuditEntry"("storeId", "idempotencyKey");
CREATE INDEX "AuditEntry_storeId_createdAt_id_idx" ON "AuditEntry"("storeId", "createdAt" DESC, "id");
CREATE INDEX "AuditEntry_storeId_category_createdAt_idx" ON "AuditEntry"("storeId", "category", "createdAt" DESC);

ALTER TABLE "AuditEntry" ADD CONSTRAINT "AuditEntry_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An entry never changes. UPDATE is always rejected. DELETE is rejected too while its store exists; it is allowed inside the
-- privacy purge (`SET LOCAL metrico.privacy_purge = 'on'`) and when the store itself is being deleted (the cascade).
CREATE FUNCTION "audit_entry_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% is append-only: write a new entry instead', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE'
     AND COALESCE(current_setting('metrico.privacy_purge', true), '') <> 'on'
     AND EXISTS (SELECT 1 FROM "Store" WHERE "id" = OLD."storeId") THEN
    RAISE EXCEPTION '% is append-only: rows can only be deleted with their store or by the privacy purge', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "AuditEntry_immutable" BEFORE UPDATE OR DELETE ON "AuditEntry"
  FOR EACH ROW EXECUTE FUNCTION "audit_entry_immutable"();

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['AuditEntry'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
