BEGIN;
DROP TRIGGER IF EXISTS automation_meta_disconnect ON "ShopifyConnection";
DROP TRIGGER IF EXISTS make_meta_disconnect ON "ShopifyConnection";
DROP TRIGGER IF EXISTS windsor_meta_disconnect ON "ShopifyConnection";
DROP FUNCTION IF EXISTS automation_meta_revoke_on_disconnect();
DROP FUNCTION IF EXISTS make_meta_revoke_on_disconnect();
DROP FUNCTION IF EXISTS windsor_meta_revoke_on_disconnect();
DROP TABLE IF EXISTS "windsor_meta_ads";
DROP FUNCTION IF EXISTS windsor_meta_destination_received();
DROP TABLE IF EXISTS "WindsorMetaFact", "WindsorMetaConnection", "MakeMetaFact", "MakeMetaBudget", "MakeMetaConnection", "AutomationMetaDaily", "AutomationMetaConnection";
-- The old release paused destinations. Merchants explicitly resume native sharing.
DELETE FROM "ConversionDestination" WHERE "configJson"->>'authSource'='MAKE_CONNECTION';
COMMIT;
