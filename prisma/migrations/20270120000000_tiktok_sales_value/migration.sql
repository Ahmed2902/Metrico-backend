-- TikTok sends the sales value of a row as total_complete_payment_rate. It counts as money when TikTok's own return on ad
-- spend times the spend of the same row gives the same amount: the rule of src/modules/tiktok/insights/tiktok-payment-value.ts,
-- applied to the rows read before it. The metric payload of each row was kept, so nothing is read from TikTok again.
WITH sent AS (
  SELECT
    native."id",
    native."spend",
    CASE WHEN native."metricsJson"->>'total_complete_payment_rate' ~ '^[0-9]{1,12}(\.[0-9]+)?$'
      THEN (native."metricsJson"->>'total_complete_payment_rate')::numeric END AS value,
    CASE WHEN native."metricsJson"->>'complete_payment_roas' ~ '^[0-9]{1,12}(\.[0-9]+)?$'
      THEN (native."metricsJson"->>'complete_payment_roas')::numeric END AS roas
  FROM "TikTokInsightDaily" AS native
  WHERE native."conversionValue" IS NULL
), matched AS (
  SELECT "id", value FROM sent
  WHERE value IS NOT NULL AND roas IS NOT NULL
    AND CASE WHEN roas = 0 OR "spend" = 0 THEN value = 0 AND roas = 0
             ELSE ABS(value - roas * "spend") <= "spend" * 0.005 + 0.01 END
), native_rows AS (
  UPDATE "TikTokInsightDaily" AS native
  SET "conversionValue" = matched.value, "updatedAt" = CURRENT_TIMESTAMP
  FROM matched WHERE native."id" = matched."id"
  RETURNING native."id"
)
UPDATE "AdvertisingDailyMetric" AS metric
SET "conversionValue" = matched.value, "updatedAt" = CURRENT_TIMESTAMP
FROM matched
WHERE metric."id" = matched."id" AND metric."metricKey" LIKE 'TIKTOK:%';
