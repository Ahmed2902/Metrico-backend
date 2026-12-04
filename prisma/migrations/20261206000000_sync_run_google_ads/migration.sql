-- Google Ads records its syncs in SyncRun like the other advertising channels.
ALTER TYPE "IntegrationProvider" ADD VALUE IF NOT EXISTS 'GOOGLE_ADS';
