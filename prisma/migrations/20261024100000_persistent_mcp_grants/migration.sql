-- Approval links and access tokens remain short-lived. Connection grants last until revoked.
ALTER TABLE "McpRefreshToken" ALTER COLUMN "expiresAt" DROP NOT NULL;

-- Preserve expired/revoked grants; never restore access that has already ended.
UPDATE "McpRefreshToken"
SET "expiresAt" = NULL
WHERE "revokedAt" IS NULL AND "expiresAt" > CURRENT_TIMESTAMP;
