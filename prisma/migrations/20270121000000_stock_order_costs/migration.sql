-- What a stock order adds to the price of the goods, and what is needed to make its prices the product cost once it arrives
-- (docs/COST_MODEL.md). Orders received before this keep "costsFrom" null: they change no cost, so no earlier month moves.
ALTER TABLE "StockPurchase"
  ADD COLUMN "freightAmount" DECIMAL(20,6),
  ADD COLUMN "customsAmount" DECIMAL(20,6),
  ADD COLUMN "costsFrom" TIMESTAMP(3),
  ADD COLUMN "costsRecordedAt" TIMESTAMP(3);

ALTER TABLE "StockPurchaseLine" ADD COLUMN "stockBefore" INTEGER;
