-- Bosta is a delivery provider like the others: its webhook deliveries go through the shared inbox.
ALTER TYPE "IntegrationProvider" ADD VALUE IF NOT EXISTS 'BOSTA';

-- The webhook URL token and the encrypted shared secret the merchant pastes into the Bosta dashboard.
ALTER TABLE "CourierConnection" ADD COLUMN "webhookSecretCiphertext" TEXT,
ADD COLUMN "webhookToken" TEXT;
CREATE UNIQUE INDEX "CourierConnection_webhookToken_key" ON "CourierConnection"("webhookToken");

-- Webhook deliveries can belong to a courier connection.
ALTER TABLE "WebhookDelivery" ADD COLUMN "courierConnectionId" UUID;
CREATE INDEX "WebhookDelivery_courierConnectionId_receivedAt_idx" ON "WebhookDelivery"("courierConnectionId", "receivedAt");
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_courierConnectionId_fkey" FOREIGN KEY ("courierConnectionId") REFERENCES "CourierConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
