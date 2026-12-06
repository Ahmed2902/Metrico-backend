-- CreateEnum
CREATE TYPE "ReportScheduleFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');
CREATE TYPE "ReportScheduleFormat" AS ENUM ('EMAIL_PDF', 'EMAIL_LINK');
CREATE TYPE "ReportScheduleResult" AS ENUM ('SENT', 'SENT_PARTIAL', 'FAILED', 'SKIPPED_BLOCKED');
CREATE TYPE "ReportDeliveryStatus" AS ENUM ('PENDING', 'PROCESSING', 'DONE');

-- CreateTable
CREATE TABLE "ReportSchedule" (
    "id" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "reportType" TEXT NOT NULL,
    "frequency" "ReportScheduleFrequency" NOT NULL,
    "weekday" INTEGER,
    "dayOfMonth" INTEGER,
    "sendHour" INTEGER NOT NULL,
    "sendMinute" INTEGER NOT NULL,
    "format" "ReportScheduleFormat" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nextSendAt" TIMESTAMP(3) NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "lastResult" "ReportScheduleResult",
    "lastError" TEXT,
    "lastReportId" UUID,
    "createdByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReportSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportScheduleRecipient" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "userId" UUID,
    "email" TEXT,
    "unsubscribedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportScheduleRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportDelivery" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "status" "ReportDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,
    "processingStartedAt" TIMESTAMP(3),
    "result" "ReportScheduleResult",
    "lastError" TEXT,
    "reportId" UUID,
    "periodFrom" DATE,
    "periodTo" DATE,
    "delivered" JSONB NOT NULL DEFAULT '[]',
    "linkId" UUID,
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReportSchedule_enabled_nextSendAt_idx" ON "ReportSchedule"("enabled", "nextSendAt");
CREATE INDEX "ReportSchedule_storeId_idx" ON "ReportSchedule"("storeId");
CREATE UNIQUE INDEX "ReportScheduleRecipient_scheduleId_userId_key" ON "ReportScheduleRecipient"("scheduleId", "userId");
CREATE UNIQUE INDEX "ReportScheduleRecipient_scheduleId_email_key" ON "ReportScheduleRecipient"("scheduleId", "email");
CREATE UNIQUE INDEX "ReportDelivery_scheduleId_dueAt_key" ON "ReportDelivery"("scheduleId", "dueAt");
CREATE INDEX "ReportDelivery_status_nextAttemptAt_idx" ON "ReportDelivery"("status", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "ReportSchedule" ADD CONSTRAINT "ReportSchedule_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReportScheduleRecipient" ADD CONSTRAINT "ReportScheduleRecipient_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ReportSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReportDelivery" ADD CONSTRAINT "ReportDelivery_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ReportSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Each recipient is a member or an outside address, never both and never neither; the schedule shape must match its frequency.
ALTER TABLE "ReportScheduleRecipient" ADD CONSTRAINT "ReportScheduleRecipient_one_kind_check" CHECK (("userId" IS NOT NULL) <> ("email" IS NOT NULL));
ALTER TABLE "ReportSchedule" ADD CONSTRAINT "ReportSchedule_time_check" CHECK ("sendHour" BETWEEN 0 AND 23 AND "sendMinute" BETWEEN 0 AND 59);
ALTER TABLE "ReportSchedule" ADD CONSTRAINT "ReportSchedule_shape_check" CHECK (
  ("frequency" = 'DAILY' AND "weekday" IS NULL AND "dayOfMonth" IS NULL) OR
  ("frequency" = 'WEEKLY' AND "weekday" BETWEEN 1 AND 7 AND "dayOfMonth" IS NULL) OR
  ("frequency" = 'MONTHLY' AND "dayOfMonth" BETWEEN 1 AND 31 AND "weekday" IS NULL)
);

-- The worker wakes at the earliest next send or delivery retry (the same signal mechanism the other queues use).
CREATE OR REPLACE FUNCTION metrico_next_work_deadline(task_name TEXT) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql STABLE AS $$
DECLARE result TIMESTAMPTZ;
BEGIN
  IF task_name IN ('shopifyWebhook','tiktokWebhook') THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE WHEN status::text = 'PROCESSING' THEN "processingStartedAt" +
        CASE WHEN provider::text = 'TIKTOK' THEN interval '5 minutes' ELSE interval '15 minutes' END + interval '1 second'
        ELSE "nextAttemptAt" END AS at
      FROM "WebhookDelivery" WHERE provider::text = CASE task_name WHEN 'shopifyWebhook' THEN 'SHOPIFY' ELSE 'TIKTOK' END
        AND attempts < 5 AND status::text IN ('QUEUED','FAILED','PROCESSING')
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'shopifySync' THEN
    SELECT MIN(COALESCE("leaseExpiresAt", "startedAt" + interval '30 minutes')) INTO result
      FROM "SyncRun" WHERE provider::text='SHOPIFY' AND "resourceType"='CatalogInventory'
      AND "activeQueueKey" IS NOT NULL AND status::text='RUNNING'
      AND COALESCE("leaseExpiresAt", "startedAt" + interval '30 minutes') > CURRENT_TIMESTAMP;
  ELSIF task_name = 'authEmail' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE WHEN status::text='PROCESSING' THEN "processingStartedAt" + interval '5 minutes 1 second' ELSE "nextAttemptAt" END AS at
      FROM "AuthEmailDelivery" WHERE status::text IN ('PENDING','PROCESSING')
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'conversionDelivery' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE WHEN status::text='PROCESSING' THEN "processingStartedAt" + interval '10 minutes 1 second' ELSE "nextAttemptAt" END AS at
      FROM "ConversionDelivery" WHERE status::text IN ('PENDING','RETRY','PROCESSING')
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'reconciliation' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE WHEN "reconciliationClaimedAt" IS NOT NULL THEN "reconciliationClaimedAt" + interval '30 minutes' ELSE "nextReconciliationAt" END AS at
      FROM "ShopifyConnection" WHERE status::text='ACTIVE'
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'advertising' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT CASE status::text WHEN 'RUNNING' THEN "claimedAt" + interval '60 minutes'
        WHEN 'BACKOFF' THEN "retryAt" ELSE LEAST("nextDailyAt", "nextCatalogAt", "manualRequestedAt") END AS at
      FROM "AdvertisingReconciliationState" WHERE status::text <> 'SUSPENDED'
    ) due WHERE at > CURRENT_TIMESTAMP;
  ELSIF task_name = 'pixelJourney' THEN
    SELECT MIN("orderLinkNextAttemptAt") INTO result FROM "StorefrontSession"
      WHERE "orderLinkStatus"::text='PENDING' AND "orderLinkNextAttemptAt" > CURRENT_TIMESTAMP;
  ELSIF task_name = 'reportSchedules' THEN
    SELECT MIN(at) INTO result FROM (
      SELECT "nextSendAt" AS at FROM "ReportSchedule" WHERE enabled
      UNION ALL
      SELECT CASE WHEN status::text='PROCESSING' THEN "processingStartedAt" + interval '10 minutes 1 second' ELSE "nextAttemptAt" END AS at
      FROM "ReportDelivery" WHERE status::text IN ('PENDING','PROCESSING')
    ) due WHERE at > CURRENT_TIMESTAMP;
  END IF;
  RETURN result;
END;
$$;

REVOKE EXECUTE ON FUNCTION metrico_next_work_deadline(TEXT) FROM PUBLIC;

-- Backend-only tables: row-level security on, no browser-role grants (CI verifies this for every table).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ReportSchedule', 'ReportScheduleRecipient', 'ReportDelivery'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM authenticated', t); END IF;
  END LOOP;
END $$;
