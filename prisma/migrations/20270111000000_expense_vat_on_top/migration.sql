-- An expense can be entered without its VAT (AHM-330, docs/VAT.md). Additive only: what exists keeps the VAT inside its amount.
ALTER TABLE "Expense" ADD COLUMN "vatOnTop" BOOLEAN NOT NULL DEFAULT false;
