import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import {
  CAPI_ENABLED,
  requireCapiEnabled,
} from '../../../src/modules/conversion-delivery/release-policy.js';
import { ConversionDeliveryService } from '../../../src/modules/conversion-delivery/conversion-delivery.service.js';
import { ManagedConversionSetupService } from '../../../src/modules/conversion-delivery/managed-conversion-setup.service.js';
import { enqueueFunnelEvents } from '../../../src/modules/conversion-delivery/funnel.repository.js';
import { authorizeBrowserSignals } from '../../../src/modules/conversion-delivery/browser-signals.js';
import { deliverMetaPurchase } from '../../../src/modules/conversion-delivery/providers/meta-conversion.provider.js';
import { deliverTikTokPurchase } from '../../../src/modules/conversion-delivery/providers/tiktok-conversion.provider.js';
import { deliverGooglePurchase } from '../../../src/modules/conversion-delivery/providers/google-conversion.provider.js';

vi.mock('../../../src/middleware/auth.middleware.js', () => ({
  requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../../../src/middleware/store.middleware.js', () => ({
  requireStoreMembership: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../../../src/modules/billing/billing.middleware.js', () => ({
  requireActiveSubscription: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
import { conversionDeliveryRouter } from '../../../src/modules/conversion-delivery/conversion-delivery.routes.js';

afterEach(() => vi.unstubAllGlobals());

it('blocks every retained provider before credentials, data access or network calls', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(CAPI_ENABLED).toBe(false);
  expect(requireCapiEnabled).toThrowError(expect.objectContaining({ code: 'CAPI_DISABLED' }));
  for (const deliver of [deliverMetaPurchase, deliverTikTokPurchase, deliverGooglePurchase]) {
    await expect(deliver({} as never, vi.fn())).rejects.toMatchObject({
      code: 'CAPI_DISABLED',
      statusCode: 410,
    });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('does not queue, claim, provision or authorize browser dispatch even when the old env flag is true', async () => {
  const service = new ConversionDeliveryService({} as never);
  await expect(service.enqueuePurchases()).resolves.toMatchObject({ enqueued: 0, candidates: 0 });
  await expect(service.processDue()).resolves.toMatchObject({ claimed: 0, delivered: 0 });
  await expect(service.configureDestination('store-a', {} as never)).rejects.toMatchObject({
    code: 'CAPI_DISABLED',
  });
  await expect(
    new ManagedConversionSetupService().enable('store-a', 'META', 'pixel'),
  ).rejects.toMatchObject({ code: 'CAPI_DISABLED' });
  await expect(enqueueFunnelEvents()).resolves.toMatchObject({ enqueued: 0 });
  await expect(authorizeBrowserSignals({} as never)).resolves.toMatchObject({ dispatches: [] });
  const workers = readFileSync('src/workers.ts', 'utf8');
  expect(workers).not.toMatch(
    /conversionEnqueueWorker|conversionDeliveryWorker|makeReportingWorker/,
  );
});

it('does not expose destination configuration or manual test endpoints', async () => {
  const app = express();
  app.use('/attribution', conversionDeliveryRouter);
  for (const path of [
    '/destinations',
    '/managed-destinations',
    '/destinations/pixel/test',
    '/destinations/pixel/test-purchase',
  ]) {
    await request(app).post(`/attribution${path}`).expect(404);
  }
  for (const path of [
    '/test-orders',
    '/tests/test-id',
    '/setup-options',
    '/destinations',
    '/deliveries',
  ]) {
    await request(app).get(`/attribution${path}`).expect(404);
  }
});
