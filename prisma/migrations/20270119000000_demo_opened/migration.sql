-- When someone of the store last opened its demo data. The server fills the demo of these stores before it is asked for.
ALTER TABLE "Store" ADD COLUMN "demoOpenedAt" TIMESTAMP(3);
