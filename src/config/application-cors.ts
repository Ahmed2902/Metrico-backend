import type { CorsOptions } from 'cors';

export function applicationCorsOptions(origins: readonly string[]): CorsOptions {
  const allowed = new Set(origins.map((value) => new URL(value).origin));
  return {
    origin(origin, callback) {
      callback(null, origin === undefined || allowed.has(origin));
    },
    credentials: true,
    exposedHeaders: ['X-Shopify-Retry-Invalid-Session-Request', 'X-Request-Id', 'Content-Disposition', 'X-Export-Total', 'X-Metrico-Money-Restricted'],
    maxAge: 600,
  };
}
