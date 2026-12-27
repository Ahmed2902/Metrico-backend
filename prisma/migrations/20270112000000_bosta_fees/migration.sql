-- Bosta's own fee per parcel, and what the merchant says about it once (AHM-330, docs/BOSTA_CONNECTION.md).
CREATE TYPE "FeeVat" AS ENUM ('NONE', 'INSIDE', 'ON_TOP');

ALTER TABLE "CourierConnection"
  ADD COLUMN "feeVat" "FeeVat",
  ADD COLUMN "feeVatPercent" DECIMAL(5,2),
  ADD COLUMN "codFeeIncluded" BOOLEAN,
  ADD COLUMN "feeCurrencyCode" TEXT;

ALTER TABLE "CourierShipment"
  ADD COLUMN "feeFinal" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "feeCheckedAt" TIMESTAMP(3),
  ADD COLUMN "deliveryAttempts" INTEGER;

-- Does the business get back the VAT it pays on what it buys? Said once by the merchant. Null: not said.
ALTER TABLE "Store" ADD COLUMN "getsVatBack" BOOLEAN;
