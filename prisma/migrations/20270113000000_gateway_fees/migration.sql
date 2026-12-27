-- Fee, VAT and payout of a card payment, kept apart (AHM-330, docs/PAYMENT_GATEWAYS.md).
ALTER TABLE "PaymentGatewayTransaction"
  ADD COLUMN "feeVatAmount" DECIMAL(20,6),
  ADD COLUMN "settledAmount" DECIMAL(20,6),
  ADD COLUMN "settledAt" TIMESTAMP(3),
  ADD COLUMN "feeCheckedAt" TIMESTAMP(3);

ALTER TABLE "PaymentGatewayConnection"
  ADD COLUMN "apiKeyCiphertext" TEXT,
  ADD COLUMN "apiKeyRejectedAt" TIMESTAMP(3);

-- The company whose fees of the month this invoice is about. Its own fees are then not counted beside it.
ALTER TABLE "VatInvoice" ADD COLUMN "covers" TEXT;
UPDATE "VatInvoice" SET "covers" = CASE WHEN "name" ILIKE '%bosta%' THEN 'BOSTA' WHEN "name" ILIKE '%paymob%' THEN 'PAYMOB' ELSE 'KASHIER' END
  WHERE "name" ILIKE ANY (ARRAY['%bosta%', '%paymob%', '%kashier%']);
