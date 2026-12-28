-- VAT in the unit costs of products, Shopify's and the merchant's own (docs/VAT.md). Null: the merchant has not said, and costs count as entered.
ALTER TABLE "Store" ADD COLUMN "unitCostVatPercent" DECIMAL(5,2), ADD COLUMN "unitCostVatOnTop" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Store" ADD CONSTRAINT "Store_unitCostVatPercent_check" CHECK ("unitCostVatPercent" IS NULL OR ("unitCostVatPercent" >= 0 AND "unitCostVatPercent" <= 100));
