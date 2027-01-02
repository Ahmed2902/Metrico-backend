-- Matching a parcel to its order by tracking number, and suggested orders a person confirms (docs/COURIER_DATA_CONTRACT.md).
ALTER TYPE "ShipmentLinkAction" ADD VALUE 'REJECTED';

ALTER TABLE "CourierShipment" ADD COLUMN "packageItems" INTEGER,
ADD COLUMN "orderMentions" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "OrderTracking" (
    "orderId" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "numbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderTracking_pkey" PRIMARY KEY ("orderId")
);
CREATE UNIQUE INDEX "OrderTracking_orderId_storeId_key" ON "OrderTracking"("orderId", "storeId");
CREATE INDEX "OrderTracking_storeId_idx" ON "OrderTracking"("storeId");
CREATE INDEX "OrderTracking_numbers_idx" ON "OrderTracking" USING GIN ("numbers");
ALTER TABLE "OrderTracking" ADD CONSTRAINT "OrderTracking_orderId_storeId_fkey" FOREIGN KEY ("orderId", "storeId") REFERENCES "Order"("id", "storeId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderTracking" ADD CONSTRAINT "OrderTracking_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backend-only table: row-level security on, no browser-role grants (CI verifies this for every table).
ALTER TABLE "OrderTracking" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "OrderTracking" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE "OrderTracking" FROM authenticated; END IF;
END $$;

-- A refused suggestion names the order, like a link. Compared as text: a new enum value cannot be used in the transaction that adds it.
ALTER TABLE "CourierShipmentOrderLink" DROP CONSTRAINT "CourierShipmentOrderLink_action_order_check";
ALTER TABLE "CourierShipmentOrderLink" ADD CONSTRAINT "CourierShipmentOrderLink_action_order_check"
  CHECK (("action"::text = 'UNLINKED') = ("orderId" IS NULL));
