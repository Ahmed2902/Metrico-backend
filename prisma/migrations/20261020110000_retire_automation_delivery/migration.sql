-- Stop stored delivery state as well as code paths. Preserve historical reports.
BEGIN;
UPDATE "ConversionDestination"
SET "status" = 'DISABLED',
    "configJson" = jsonb_set(CASE WHEN jsonb_typeof("configJson") = 'object' THEN "configJson" ELSE '{}'::jsonb END, '{deliveryMode}', '"PAUSED"'::jsonb),
    "updatedAt" = now()
WHERE "status" = 'ACTIVE';

UPDATE "ConversionDelivery"
SET "status" = 'SKIPPED', "reasonCode" = 'CAPI_DISABLED',
    "lastError" = 'Conversion delivery is unavailable in this release.',
    "processingStartedAt" = NULL, "testCodeCiphertext" = NULL, "updatedAt" = now()
WHERE "status" IN ('PENDING', 'PROCESSING', 'RETRY');

-- Retired transport credentials are no longer needed. Keep imported fact history.
UPDATE "MakeMetaConnection"
SET "apiTokenCiphertext" = NULL, "reportingEnabled" = false,
    "capiEnabled" = false, "funnelEvents" = false,
    "syncLeaseUntil" = NULL, "revision" = gen_random_uuid(), "updatedAt" = now();
UPDATE "AutomationMetaConnection"
SET "tokenHash" = NULL, "tokenHint" = NULL, "updatedAt" = now();
COMMIT;
