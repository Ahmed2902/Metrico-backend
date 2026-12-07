-- AHM-226 (11.2): invite, remove and count team members.
ALTER TABLE "StoreMembership" ADD COLUMN "disabledAt" TIMESTAMP(3), ADD COLUMN "disabledReason" TEXT;

ALTER TABLE "ShopifyUserIdentity" ADD COLUMN "email" TEXT, ADD COLUMN "displayName" TEXT;

CREATE TABLE "StoreInvitation" (
  "id" UUID NOT NULL,
  "storeId" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "role" "StoreRole" NOT NULL,
  "invitedByUserId" UUID,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "acceptedAt" TIMESTAMP(3),
  "acceptedByUserId" UUID,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StoreInvitation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StoreInvitation_role_not_owner" CHECK ("role" <> 'OWNER')
);

CREATE INDEX "StoreInvitation_storeId_email_idx" ON "StoreInvitation"("storeId", "email");
CREATE INDEX "StoreInvitation_storeId_acceptedAt_revokedAt_expiresAt_idx" ON "StoreInvitation"("storeId", "acceptedAt", "revokedAt", "expiresAt");

ALTER TABLE "StoreInvitation" ADD CONSTRAINT "StoreInvitation_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
