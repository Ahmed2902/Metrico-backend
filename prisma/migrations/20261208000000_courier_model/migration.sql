-- CreateEnum
CREATE TYPE "CourierProvider" AS ENUM ('BOSTA');

-- CreateEnum
CREATE TYPE "ShipmentKind" AS ENUM ('FORWARD', 'EXCHANGE', 'CUSTOMER_RETURN', 'RETURN_TO_SENDER', 'CASH_COLLECTION', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURN_IN_PROGRESS', 'RETURNED', 'CANCELLED', 'EXCEPTION', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "ShipmentEventSource" AS ENUM ('WEBHOOK', 'POLL', 'IMPORT');

-- CreateEnum
CREATE TYPE "ShipmentLinkAction" AS ENUM ('LINKED', 'UNLINKED');

-- CreateEnum
CREATE TYPE "ShipmentLinkMethod" AS ENUM ('AUTO_EXACT', 'MANUAL');

-- CreateTable
CREATE TABLE "CourierConnection" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "provider" "CourierProvider" NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "credentialCiphertext" TEXT NOT NULL,
    "externalAccountId" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "lastSyncedAt" TIMESTAMP(3),
    "lastSyncStatus" "SyncStatus",
    "lastSyncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierShipment" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "courierConnectionId" UUID NOT NULL,
    "provider" "CourierProvider" NOT NULL,
    "providerShipmentId" TEXT NOT NULL,
    "trackingNumber" TEXT,
    "merchantReference" TEXT,
    "kind" "ShipmentKind" NOT NULL DEFAULT 'UNKNOWN',
    "rawType" TEXT,
    "status" "ShipmentStatus" NOT NULL DEFAULT 'UNKNOWN',
    "rawState" TEXT,
    "rawStatusLabel" TEXT,
    "statusOccurredAt" TIMESTAMP(3),
    "codAmount" DECIMAL(20,6),
    "currencyCode" TEXT,
    "shippingFeeAmount" DECIMAL(20,6),
    "codFeeAmount" DECIMAL(20,6),
    "feeDetails" JSONB,
    "destinationCity" TEXT,
    "destinationZone" TEXT,
    "providerCreatedAt" TIMESTAMP(3),
    "providerUpdatedAt" TIMESTAMP(3),
    "successorShipmentId" UUID,
    "linkedOrderId" UUID,
    "raw" JSONB,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierShipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierShipmentEvent" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "shipmentId" UUID NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "rawType" TEXT NOT NULL DEFAULT '',
    "rawState" TEXT NOT NULL DEFAULT '',
    "status" "ShipmentStatus" NOT NULL,
    "source" "ShipmentEventSource" NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierShipmentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierShipmentOrderLink" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "shipmentId" UUID NOT NULL,
    "orderId" UUID,
    "action" "ShipmentLinkAction" NOT NULL,
    "method" "ShipmentLinkMethod" NOT NULL,
    "actorUserId" TEXT,
    "reason" TEXT,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierShipmentOrderLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CourierConnection_provider_status_idx" ON "CourierConnection"("provider", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CourierConnection_storeId_provider_key" ON "CourierConnection"("storeId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "CourierConnection_id_storeId_key" ON "CourierConnection"("id", "storeId");

-- CreateIndex
CREATE INDEX "CourierShipment_storeId_status_idx" ON "CourierShipment"("storeId", "status");

-- CreateIndex
CREATE INDEX "CourierShipment_storeId_linkedOrderId_idx" ON "CourierShipment"("storeId", "linkedOrderId");

-- CreateIndex
CREATE INDEX "CourierShipment_storeId_merchantReference_idx" ON "CourierShipment"("storeId", "merchantReference");

-- CreateIndex
CREATE INDEX "CourierShipment_storeId_trackingNumber_idx" ON "CourierShipment"("storeId", "trackingNumber");

-- CreateIndex
CREATE INDEX "CourierShipment_courierConnectionId_idx" ON "CourierShipment"("courierConnectionId");

-- CreateIndex
CREATE UNIQUE INDEX "CourierShipment_storeId_provider_providerShipmentId_key" ON "CourierShipment"("storeId", "provider", "providerShipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "CourierShipment_id_storeId_key" ON "CourierShipment"("id", "storeId");

-- CreateIndex
CREATE INDEX "CourierShipmentEvent_storeId_shipmentId_occurredAt_idx" ON "CourierShipmentEvent"("storeId", "shipmentId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "CourierShipmentEvent_shipmentId_occurredAt_rawType_rawState_key" ON "CourierShipmentEvent"("shipmentId", "occurredAt", "rawType", "rawState");

-- CreateIndex
CREATE INDEX "CourierShipmentOrderLink_storeId_shipmentId_createdAt_idx" ON "CourierShipmentOrderLink"("storeId", "shipmentId", "createdAt");

-- CreateIndex
CREATE INDEX "CourierShipmentOrderLink_storeId_orderId_idx" ON "CourierShipmentOrderLink"("storeId", "orderId");

-- AddForeignKey
ALTER TABLE "CourierConnection" ADD CONSTRAINT "CourierConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipment" ADD CONSTRAINT "CourierShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipment" ADD CONSTRAINT "CourierShipment_courierConnectionId_storeId_fkey" FOREIGN KEY ("courierConnectionId", "storeId") REFERENCES "CourierConnection"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipment" ADD CONSTRAINT "CourierShipment_linkedOrderId_storeId_fkey" FOREIGN KEY ("linkedOrderId", "storeId") REFERENCES "Order"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipment" ADD CONSTRAINT "CourierShipment_successorShipmentId_fkey" FOREIGN KEY ("successorShipmentId") REFERENCES "CourierShipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipmentEvent" ADD CONSTRAINT "CourierShipmentEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipmentEvent" ADD CONSTRAINT "CourierShipmentEvent_shipmentId_storeId_fkey" FOREIGN KEY ("shipmentId", "storeId") REFERENCES "CourierShipment"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipmentOrderLink" ADD CONSTRAINT "CourierShipmentOrderLink_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipmentOrderLink" ADD CONSTRAINT "CourierShipmentOrderLink_shipmentId_storeId_fkey" FOREIGN KEY ("shipmentId", "storeId") REFERENCES "CourierShipment"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierShipmentOrderLink" ADD CONSTRAINT "CourierShipmentOrderLink_orderId_storeId_fkey" FOREIGN KEY ("orderId", "storeId") REFERENCES "Order"("id", "storeId") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A shipment cannot succeed itself.
ALTER TABLE "CourierShipment" ADD CONSTRAINT "CourierShipment_successor_not_self_check"
  CHECK ("successorShipmentId" IS NULL OR "successorShipmentId" <> "id");

-- A link row says what happened: LINKED names an order, UNLINKED names none; an automatic match has no
-- person, a manual one always has one.
ALTER TABLE "CourierShipmentOrderLink" ADD CONSTRAINT "CourierShipmentOrderLink_action_order_check"
  CHECK (("action" = 'LINKED') = ("orderId" IS NOT NULL));
ALTER TABLE "CourierShipmentOrderLink" ADD CONSTRAINT "CourierShipmentOrderLink_method_actor_check"
  CHECK (("method" = 'MANUAL') = ("actorUserId" IS NOT NULL));

-- Append-only history. UPDATE is always rejected. DELETE is rejected too, except inside the privacy purge,
-- which opens its transaction with `SET LOCAL metrico.privacy_purge = 'on'`.
CREATE FUNCTION "courier_history_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% is append-only: rows cannot be updated', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' AND COALESCE(current_setting('metrico.privacy_purge', true), '') <> 'on' THEN
    RAISE EXCEPTION '% is append-only: rows can only be deleted by the privacy purge', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER "CourierShipmentEvent_append_only" BEFORE UPDATE OR DELETE ON "CourierShipmentEvent"
  FOR EACH ROW EXECUTE FUNCTION "courier_history_append_only"();
CREATE TRIGGER "CourierShipmentOrderLink_append_only" BEFORE UPDATE OR DELETE ON "CourierShipmentOrderLink"
  FOR EACH ROW EXECUTE FUNCTION "courier_history_append_only"();

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['CourierConnection', 'CourierShipment', 'CourierShipmentEvent', 'CourierShipmentOrderLink'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
