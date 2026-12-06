-- The merchant's choice of which Shopify locations count toward sellable stock (AHM-196). Null follows Shopify.
ALTER TABLE "Location" ADD COLUMN "countsTowardStock" BOOLEAN;
