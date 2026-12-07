-- AHM-225 (11.1): Owner, Admin, Analyst, Viewer. Every existing MEMBER becomes ANALYST (decided 2026-12-04).
-- The enum is replaced rather than extended: a new enum value cannot be used in the transaction that adds it, and MEMBER
-- should not linger as a fifth, meaningless role.
ALTER TYPE "StoreRole" RENAME TO "StoreRole_old";
CREATE TYPE "StoreRole" AS ENUM ('OWNER', 'ADMIN', 'ANALYST', 'VIEWER');

ALTER TABLE "StoreMembership" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "StoreMembership"
  ALTER COLUMN "role" TYPE "StoreRole"
  USING (CASE "role"::text WHEN 'MEMBER' THEN 'ANALYST' ELSE "role"::text END)::"StoreRole";
ALTER TABLE "StoreMembership" ALTER COLUMN "role" SET DEFAULT 'ANALYST';

DROP TYPE "StoreRole_old";
