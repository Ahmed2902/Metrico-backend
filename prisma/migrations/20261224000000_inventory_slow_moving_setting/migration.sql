-- Stock with more days of cover than this is slow-moving (AHM-200). Part of the store's inventory planning settings.
ALTER TABLE "Store" ADD COLUMN "inventorySlowMovingDays" INTEGER NOT NULL DEFAULT 90;
ALTER TABLE "Store" ADD CONSTRAINT "Store_inventorySlowMovingDays_check" CHECK ("inventorySlowMovingDays" >= 1 AND "inventorySlowMovingDays" <= 730);
