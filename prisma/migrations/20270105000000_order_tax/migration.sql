-- The tax Shopify reports on an order (docs/SALES_WITHOUT_TAX.md). Additive: every column is nullable and has no default, so
-- no table is rewritten and earlier code keeps working. NULL means "not read from Shopify", never "no tax".
ALTER TABLE "Order"
  ADD COLUMN "taxesIncluded" BOOLEAN,
  ADD COLUMN "currentShippingTaxAmount" DECIMAL(20,6);

ALTER TABLE "OrderLineItem"
  ADD COLUMN "taxLines" JSONB,
  ADD COLUMN "priceAfterDiscountsBeforeTax" DECIMAL(20,6);
