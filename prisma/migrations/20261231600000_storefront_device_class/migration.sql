-- AHM-247: device class only (MOBILE, TABLET, DESKTOP, UNKNOWN). The raw user agent is not stored.
-- Existing rows stay NULL, meaning "not captured". No new table, so RLS and grants are unchanged.
ALTER TABLE "StorefrontEvent" ADD COLUMN "deviceClass" VARCHAR(16);
ALTER TABLE "StorefrontSession" ADD COLUMN "deviceClass" VARCHAR(16);
