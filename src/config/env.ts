import 'dotenv/config';
import { z } from 'zod';
import { assertShopifyProductionConfig } from './shopify-production.js';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  CONVERSION_DELIVERY_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  LEGACY_MERCHANT_AUTH_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  DEV_AUTO_SESSION_ENABLED: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  DEV_AUTO_SESSION_STORE_ID: z.string().uuid().optional(),
  PORT: z.coerce.number().int().positive().max(65535).default(3001),
  APP_URL: z.string().url().optional(),
  FRONTEND_URL: z.string().url().optional(),
  DATABASE_URL: z.string().min(1),
  DATABASE_LISTENER_URL: z.string().min(1).optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(1_800_000).default(300_000),
  DATABASE_POOL_CONNECTION_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(60_000)
    .default(5_000),
  CORS_ORIGIN: z.string().url().optional(),
  SENTRY_DSN: z.string().url().optional(),
  SENTRY_RELEASE: z
    .string()
    .regex(/^[a-zA-Z0-9_.-]{1,200}$/)
    .optional(),
  SENTRY_SERVICE: z.enum(['api', 'worker', 'combined']).default('api'),
  SENTRY_WORKER_MONITOR_SLUG: z
    .string()
    .regex(/^[a-z0-9_-]{1,128}$/)
    .optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_REQUEST_PERFORMANCE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  EXTERNAL_PAYLOAD_LOGGING_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  SLOW_REQUEST_THRESHOLD_MS: z.coerce.number().int().positive().default(1_000),
  REDIS_REST_URL: z.string().url(),
  REDIS_REST_TOKEN: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ISSUER: z.string().min(1).default('shopify-intelligence-api'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  TOKEN_ENCRYPTION_KEY: z.string().min(1),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  GOOGLE_REDIRECT_URI: z.string().url().optional(),
  GOOGLE_FRONTEND_REDIRECT_URI: z.string().url().optional(),
  GOOGLE_ADS_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_ADS_CLIENT_SECRET: z.string().min(1).optional(),
  GOOGLE_ADS_REDIRECT_URI: z.string().url().optional(),
  GOOGLE_ADS_STATE_SECRET: z.string().min(32).optional(),
  GOOGLE_ADS_API_VERSION: z
    .string()
    .regex(/^v\d+$/)
    .default('v25'),
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_FROM: z.string().min(3).optional(),
  /** The operator who also gets every sync alert, with the store named. Leave unset for merchants only. */
  OPERATOR_ALERT_EMAIL: z.string().email().optional(),
  EMAIL_VERIFICATION_URL: z.string().url().optional(),
  PASSWORD_RESET_URL: z.string().url().optional(),
  SHOPIFY_CLIENT_ID: z.string().min(1),
  SHOPIFY_CLIENT_SECRET: z.string().min(1),
  SHOPIFY_SCOPES: z.string().min(1),
  SHOPIFY_REDIRECT_URI: z.string().url(),
  SHOPIFY_API_VERSION: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .default('2026-07'),
  SHOPIFY_STATE_SECRET: z.string().min(32),
  SHOPIFY_APP_PRICING_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  SHOPIFY_PARTNER_ORG_ID: z.string().min(1).optional(),
  SHOPIFY_PARTNER_API_ACCESS_TOKEN: z.string().min(1).optional(),
  SHOPIFY_PARTNER_APP_ID: z
    .string()
    .regex(/^gid:\/\/shopify\/App\/\d+$/)
    .optional(),
  SHOPIFY_PARTNER_API_VERSION: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .default('2026-07'),
  SHOPIFY_APP_HANDLE: z.string().min(1).optional(),
  SHOPIFY_ESSENTIALS_PLAN_HANDLE: z.string().min(1).optional(),
  SHOPIFY_PRO_PLAN_HANDLE: z.string().min(1).optional(),
  SHOPIFY_BILLING_VERIFY_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  /**
   * Fetch only the region of an order's shipping address (country, province, city) to build delivery regions (AHM-192).
   * Shopify gates address fields behind protected customer data approval, so this stays off until the app has it.
   */
  SHOPIFY_ORDER_REGION_SYNC: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Fetch only the id of an order's customer, stored as a store-scoped hash, to build customer cohorts and LTV (AHM-187).
   * Shopify gates the customer object behind the read_customers scope and protected customer data approval, so this
   * stays off until the app has both.
   */
  SHOPIFY_ORDER_CUSTOMER_SYNC: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  SHOPIFY_ENHANCED_MATCHING_APPROVED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  SHOPIFY_ENHANCED_MATCHING_FIELDS: z
    .string()
    .default('email,phone,name,address,customer_id')
    .transform((value) =>
      value
        .split(',')
        .map((field) => field.trim())
        .filter(Boolean),
    )
    .pipe(
      z
        .array(z.enum(['email', 'phone', 'name', 'address', 'customer_id', 'client_ip']))
        .min(1)
        .max(6),
    ),
  PIXEL_COLLECTOR_URL: z.string().url().optional(),
  PIXEL_COLLECTOR_PROXY_MODE: z.enum(['express', 'azure-container-apps']).default('express'),
  PIXEL_RAW_EVENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(90),
  META_APP_ID: z.string().default(''),
  META_APP_SECRET: z.string().default(''),
  META_SCOPES: z.string().min(1).default('ads_read'),
  META_REDIRECT_URI: z.string().url().optional(),
  META_API_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/)
    .default('v26.0'),
  META_STATE_SECRET: z.string().default(''),
  META_INITIAL_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(365).default(365),
  META_REFRESH_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(365).default(35),
  TIKTOK_APP_ID: z.string().default(''),
  TIKTOK_APP_SECRET: z.string().default(''),
  TIKTOK_SCOPES: z.string().default(''),
  // Operator assertion of approved OAuth authority for pixel/list and event/track.
  // This does not grant TikTok permission. Enable only after a live permission check.
  TIKTOK_EVENTS_API_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  TIKTOK_REDIRECT_URI: z.string().url().optional(),
  TIKTOK_API_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/)
    .default('v1.3'),
  TIKTOK_STATE_SECRET: z.string().default(''),
  TIKTOK_WEBHOOK_URL: z.string().url().optional(),
  TIKTOK_WEBHOOK_MAX_AGE_SECONDS: z.coerce.number().int().positive().default(300),
  // Bosta API (API-key authentication). HTTPS only: the key travels in the Authorization header.
  BOSTA_API_BASE_URL: z
    .string()
    .url()
    .refine((value) => value.startsWith('https://'), 'BOSTA_API_BASE_URL must use https')
    .default('https://app.bosta.co/api/v2'),
  // Paymob API. HTTPS only: the merchant's API key travels in the request.
  PAYMOB_API_BASE_URL: z
    .string()
    .url()
    .refine((value) => value.startsWith('https://'), 'PAYMOB_API_BASE_URL must use https')
    .default('https://accept.paymob.com'),
  // Read as plain strings so a typo fails closed to manual_beta instead of stopping the server.
  META_ACCESS_MODE: z.string().optional(),
  META_SELF_SERVE_APPROVAL_CONFIRMED: z.string().optional(),
});

const parsedEnv = envSchema.parse(process.env);
const devAutoSessionEnabled =
  parsedEnv.DEV_AUTO_SESSION_ENABLED ?? parsedEnv.NODE_ENV === 'development';
if (devAutoSessionEnabled && parsedEnv.NODE_ENV !== 'development') {
  throw new Error('DEV_AUTO_SESSION_ENABLED=true is permitted only when NODE_ENV=development');
}
const vercelProductionUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : undefined;
const appUrl = parsedEnv.APP_URL ?? vercelProductionUrl ?? `http://localhost:${parsedEnv.PORT}`;
const frontendUrl = parsedEnv.FRONTEND_URL ?? parsedEnv.CORS_ORIGIN ?? 'http://localhost:3000';
const backendOrigin = new URL(appUrl).origin;
const frontendOrigin = new URL(frontendUrl).origin;
const corsOrigin = new URL(parsedEnv.CORS_ORIGIN ?? frontendOrigin).origin;
function isLoopbackUrl(value: string): boolean {
  const hostname = new URL(value).hostname.toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}
if (parsedEnv.NODE_ENV === 'production') {
  assertShopifyProductionConfig(parsedEnv, [appUrl, frontendUrl, corsOrigin]);
  if (isLoopbackUrl(appUrl)) throw new Error('APP_URL must be a public backend URL in production');
  if (isLoopbackUrl(frontendUrl))
    throw new Error('FRONTEND_URL (or CORS_ORIGIN) must be a public frontend URL in production');
  if (isLoopbackUrl(corsOrigin))
    throw new Error('CORS_ORIGIN must not point to localhost in production');
  if (isLoopbackUrl(parsedEnv.SHOPIFY_REDIRECT_URI))
    throw new Error('SHOPIFY_REDIRECT_URI must be a public callback URL in production');
}
export const env = {
  ...parsedEnv,
  DEV_AUTO_SESSION_ENABLED: devAutoSessionEnabled,
  APP_URL: appUrl,
  FRONTEND_URL: frontendOrigin,
  CORS_ORIGIN: corsOrigin,
  EMAIL_VERIFICATION_URL:
    parsedEnv.EMAIL_VERIFICATION_URL ??
    new URL('/auth/verify-email', `${frontendOrigin}/`).toString(),
  PASSWORD_RESET_URL:
    parsedEnv.PASSWORD_RESET_URL ??
    new URL('/auth/reset-password', `${frontendOrigin}/`).toString(),
  TIKTOK_WEBHOOK_URL:
    parsedEnv.TIKTOK_WEBHOOK_URL ??
    new URL('/v1/integrations/tiktok/webhooks', `${backendOrigin}/`).toString(),
  TIKTOK_WEBHOOK_URL_EXPLICIT: Boolean(parsedEnv.TIKTOK_WEBHOOK_URL),
};
