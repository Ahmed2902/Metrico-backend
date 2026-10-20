process.env.NODE_ENV = 'test';
// Retained algorithm suites mock the hard release policy explicitly.
process.env.CONVERSION_DELIVERY_ENABLED ??= 'true';
// Existing auth suites explicitly test the temporary migration rollback path.
process.env.LEGACY_MERCHANT_AUTH_ENABLED ??= 'true';
process.env.APP_URL ??= 'http://localhost:3001';
process.env.FRONTEND_URL ??= 'http://localhost:3000';
process.env.DATABASE_URL ??=
  'postgresql://postgres:postgres@localhost:5432/shopify_intelligence_test';
process.env.CORS_ORIGIN ??= 'http://localhost:3000';
process.env.LOG_LEVEL ??= 'silent';
process.env.REDIS_REST_URL ??= 'https://redis.test';
process.env.REDIS_REST_TOKEN ??= 'test-redis-token';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-that-is-longer-than-thirty-two-characters';
process.env.JWT_ISSUER ??= 'shopify-intelligence-api-test';
process.env.ACCESS_TOKEN_TTL_SECONDS ??= '900';
process.env.REFRESH_TOKEN_TTL_DAYS ??= '30';
process.env.TOKEN_ENCRYPTION_KEY ??= 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
process.env.GOOGLE_CLIENT_ID ??= 'test-google-client-id.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET ??= 'test-google-client-secret';
process.env.GOOGLE_REDIRECT_URI ??= 'http://localhost:3001/v1/auth/google/callback';
process.env.GOOGLE_FRONTEND_REDIRECT_URI ??= 'http://localhost:3000/auth/callback';
process.env.GOOGLE_ADS_CLIENT_ID ??= 'test-google-ads-client-id.apps.googleusercontent.com';
process.env.GOOGLE_ADS_CLIENT_SECRET ??= 'test-google-ads-client-secret';
process.env.GOOGLE_ADS_REDIRECT_URI ??= 'http://localhost:3001/v1/integrations/google-ads/callback';
process.env.GOOGLE_ADS_STATE_SECRET ??=
  'test-google-ads-state-secret-that-is-over-thirty-two-characters';
process.env.GOOGLE_ADS_API_VERSION ??= 'v25';
process.env.RESEND_API_KEY ??= 're_test_key';
process.env.RESEND_FROM ??= 'Test App <onboarding@resend.dev>';
process.env.EMAIL_VERIFICATION_URL ??= 'http://localhost:3000/auth/verify-email';
process.env.PASSWORD_RESET_URL ??= 'http://localhost:3000/auth/reset-password';
process.env.SHOPIFY_CLIENT_ID ??= 'test-shopify-client-id';
process.env.SHOPIFY_CLIENT_SECRET ??= 'test-shopify-client-secret';
process.env.SHOPIFY_SCOPES ??=
  'read_products,read_inventory,read_locations,read_orders,write_pixels,read_customer_events';
process.env.SHOPIFY_REDIRECT_URI ??= 'http://localhost:3000/api/shopify/callback';
process.env.SHOPIFY_API_VERSION ??= '2026-07';
process.env.SHOPIFY_STATE_SECRET ??= 'test-shopify-state-secret-that-is-over-thirty-two-characters';
process.env.PIXEL_COLLECTOR_URL ??= 'http://localhost:3001/v1/pixel/events';
process.env.PIXEL_RAW_EVENT_RETENTION_DAYS ??= '90';
process.env.META_APP_ID ??= 'test-meta-app-id';
process.env.META_APP_SECRET ??= 'test-meta-app-secret';
process.env.META_SCOPES ??= 'ads_read,business_management,catalog_management';
process.env.META_REDIRECT_URI ??= 'http://localhost:3001/v1/integrations/meta/callback';
process.env.META_API_VERSION ??= 'v26.0';
process.env.META_STATE_SECRET ??= 'test-meta-state-secret-that-is-over-thirty-two-characters';
process.env.TIKTOK_APP_ID ??= 'test-tiktok-app-id';
process.env.TIKTOK_APP_SECRET ??= 'test-tiktok-app-secret';
process.env.TIKTOK_SCOPES ??= '';
process.env.TIKTOK_REDIRECT_URI ??= 'http://localhost:3001/v1/integrations/tiktok/callback';
process.env.TIKTOK_API_VERSION ??= 'v1.3';
process.env.TIKTOK_STATE_SECRET ??= 'test-tiktok-state-secret-that-is-over-thirty-two-characters';
process.env.TIKTOK_WEBHOOK_URL ??= 'http://localhost:3001/v1/integrations/tiktok/webhooks';
process.env.TIKTOK_WEBHOOK_MAX_AGE_SECONDS ??= '300';

