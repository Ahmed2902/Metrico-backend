-- The shipping part of a refund, as Shopify gives it. Null: not read. It tells money given back on the order apart from a shipping refund (docs/CALCULATION_RULES.md).
ALTER TABLE "Refund" ADD COLUMN "shippingSubtotal" DECIMAL(20,6), ADD COLUMN "shippingTax" DECIMAL(20,6);
