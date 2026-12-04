import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app } from '../../src/app.js';
import { googleAdsRouter, googleAdsStoreRouter } from '../../src/modules/google-ads/google-ads.routes.js';
import { router } from '../../src/routes.js';

const storeId = 'e3a4529d-c72f-42c0-af41-e758cdda0ffd';

// The Google Ads card calls these paths. They were once unmounted, which made Connect fail with
// "Route POST … was not found". An unauthenticated call must reach the auth check, never the 404.
function mountedRouters() {
  return (router as unknown as { stack: Array<{ handle: unknown; matchers?: Array<(p: string) => unknown> }> }).stack;
}

describe('Google Ads routes are mounted', () => {
  it('mounts the store router under /integrations/google-ads', () => {
    const layer = mountedRouters().find((item) => item.handle === googleAdsStoreRouter);
    expect(layer).toBeDefined();
    expect(layer!.matchers!.some((match) => match('/v1/stores/abc/integrations/google-ads/install'))).toBe(true);
  });

  it('mounts the OAuth callback router under /v1/integrations/google-ads', () => {
    const layer = mountedRouters().find((item) => item.handle === googleAdsRouter);
    expect(layer).toBeDefined();
    expect(layer!.matchers!.some((match) => match('/v1/integrations/google-ads/callback'))).toBe(true);
  });

  it.each([
    ['post', `/v1/stores/${storeId}/integrations/google-ads/install`],
    ['get', `/v1/stores/${storeId}/integrations/google-ads/status`],
    ['post', `/v1/stores/${storeId}/integrations/google-ads/disconnect`],
    ['get', `/v1/stores/${storeId}/integrations/google-ads/customers`],
  ] as const)('%s %s needs a session instead of returning NOT_FOUND', async (method, path) => {
    const response = await request(app)[method](path);
    expect(response.status).toBe(401);
    expect(response.body.error?.code).not.toBe('NOT_FOUND');
  });

  it('serves the OAuth callback', async () => {
    const response = await request(app).get('/v1/integrations/google-ads/callback');
    expect(response.body?.error?.code).not.toBe('NOT_FOUND');
  });
});
