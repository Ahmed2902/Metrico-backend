-- Normalise "which accounts/catalogs are selected": a flag on each account / catalog row replaces the
-- selectedAccountIds / selectedCatalogIds arrays on AdConnection (one fact, stored once, joinable).
ALTER TABLE "MetaAdAccount" ADD COLUMN "selected" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "MetaProductCatalog" ADD COLUMN "selected" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TikTokAdvertiser" ADD COLUMN "selected" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TikTokCatalog" ADD COLUMN "selected" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "GoogleAdsCustomer" ADD COLUMN "selected" BOOLEAN NOT NULL DEFAULT false;

-- Carry existing selections over. A selected id with no matching account/catalog row cannot be
-- represented and is dropped; the merchant re-selects it on the next connect.
UPDATE "MetaAdAccount" a SET "selected" = true FROM "AdConnection" c
  WHERE a."adConnectionId" = c."id" AND c."provider" = 'META' AND a."metaAccountId" = ANY (c."selectedAccountIds");
UPDATE "MetaProductCatalog" a SET "selected" = true FROM "AdConnection" c
  WHERE a."adConnectionId" = c."id" AND c."provider" = 'META' AND a."metaCatalogId" = ANY (c."selectedCatalogIds");
UPDATE "TikTokAdvertiser" a SET "selected" = true FROM "AdConnection" c
  WHERE a."adConnectionId" = c."id" AND c."provider" = 'TIKTOK' AND a."advertiserId" = ANY (c."selectedAccountIds");
UPDATE "TikTokCatalog" a SET "selected" = true FROM "AdConnection" c
  WHERE a."adConnectionId" = c."id" AND c."provider" = 'TIKTOK' AND a."tiktokCatalogId" = ANY (c."selectedCatalogIds");
UPDATE "GoogleAdsCustomer" a SET "selected" = true FROM "AdConnection" c
  WHERE a."adConnectionId" = c."id" AND c."provider" = 'GOOGLE_ADS' AND a."customerId" = ANY (c."selectedAccountIds");

ALTER TABLE "AdConnection" DROP COLUMN "selectedAccountIds";
ALTER TABLE "AdConnection" DROP COLUMN "selectedCatalogIds";
