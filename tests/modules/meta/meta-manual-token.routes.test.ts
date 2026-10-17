import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';

const { service, configureDestination, billing } = vi.hoisted(() => ({
  service: { connectManualToken: vi.fn() },
  configureDestination: vi.fn(),
  billing: vi.fn(),
}));
vi.mock('../../../src/modules/meta/meta.service.js', () => ({ metaService: service }));
vi.mock('../../../src/modules/conversion-delivery/conversion-delivery.service.js', () => ({
  conversionDeliveryService: { configureDestination },
}));
vi.mock('../../../src/modules/billing/billing.service.js', () => ({
  billingService: { confirmAdProvider: vi.fn() },
}));
vi.mock('../../../src/modules/billing/billing.middleware.js', () => ({
  requireAdProviderEntitlement: () => billing,
}));
vi.mock('../../../src/middleware/auth.middleware.js', () => ({
  requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../../../src/middleware/rate-limit.middleware.js', () => ({
  rateLimit: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
import { metaStoreRouter } from '../../../src/modules/meta/meta.routes.js';
import { errorHandler } from '../../../src/middleware/error-handler.js';

const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const input = { accessToken: 'external-token', appId: '123456789', appSecret: 'a'.repeat(32) };
function app(role: 'OWNER' | 'ADMIN' | 'MEMBER', member = true) {
  const result = express();
  result.use(express.json());
  result.use((req, _res, next) => {
    req.context = { userId: 'user-a', storeAccess: member ? [{ storeId, role }] : [] };
    next();
  });
  result.use('/stores/:storeId/integrations/meta', metaStoreRouter);
  result.use(errorHandler);
  return result;
}
beforeEach(() => {
  vi.clearAllMocks();
  service.connectManualToken.mockResolvedValue({
    connectionMethod: 'MANUAL_TOKEN',
    scopes: ['ads_read'],
  });
  configureDestination.mockResolvedValue({
    id: 'destination-id',
    configJson: { deliveryMode: 'SHADOW' },
  });
  billing.mockImplementation((_req: Request, _res: Response, next: NextFunction) => next());
});
it('accepts owner credentials without exposing them in the response', async () => {
  const response = await request(app('OWNER'))
    .post(`/stores/${storeId}/integrations/meta/manual-token`)
    .send(input)
    .expect(200);
  expect(service.connectManualToken).toHaveBeenCalledWith('user-a', storeId, input);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(JSON.stringify(response.body)).not.toContain(input.accessToken);
});
it.each(['manual-token', 'manual-capi'])(
  'protects %s with membership, role and billing',
  async (path) => {
    await request(app('MEMBER'))
      .post(`/stores/${storeId}/integrations/meta/${path}`)
      .send(input)
      .expect(403);
    await request(app('OWNER', false))
      .post(`/stores/${storeId}/integrations/meta/${path}`)
      .send(input)
      .expect(404);
    billing.mockImplementation((_req: Request, res: Response) => res.sendStatus(402));
    await request(app('OWNER'))
      .post(`/stores/${storeId}/integrations/meta/${path}`)
      .send(input)
      .expect(402);
    expect(service.connectManualToken).not.toHaveBeenCalled();
    expect(configureDestination).not.toHaveBeenCalled();
  },
);
it('rejects malformed or client-overridden credential fields', async () => {
  for (const value of [
    { ...input, appId: '../me' },
    { ...input, appSecret: 'wrong' },
    { ...input, storeId: 'another' },
  ]) {
    await request(app('OWNER'))
      .post(`/stores/${storeId}/integrations/meta/manual-token`)
      .send(value)
      .expect(400);
  }
  expect(service.connectManualToken).not.toHaveBeenCalled();
});
it('saves a CAPI-only destination in preview without creating a reporting connection', async () => {
  await request(app('ADMIN'))
    .post(`/stores/${storeId}/integrations/meta/manual-capi`)
    .send({
      accessToken: 'capi-only-token',
      datasetId: '123456',
      testEventCode: 'TEST123',
    })
    .expect(200);
  expect(configureDestination).toHaveBeenCalledWith(
    storeId,
    expect.objectContaining({
      provider: 'META',
      externalId: '123456',
      accessToken: 'capi-only-token',
      config: expect.objectContaining({
        deliveryMode: 'SHADOW',
        testEventCode: 'TEST123',
        browserEvents: false,
      }),
    }),
  );
  expect(service.connectManualToken).not.toHaveBeenCalled();
});
it('does not allow live delivery or a missing test code through the manual CAPI form', async () => {
  const url = `/stores/${storeId}/integrations/meta/manual-capi`;
  await request(app('OWNER'))
    .post(url)
    .send({ accessToken: 'capi-only-token', datasetId: '123456' })
    .expect(400);
  await request(app('OWNER'))
    .post(url)
    .send({
      accessToken: 'capi-only-token',
      datasetId: '123456',
      testEventCode: 'TEST123',
      deliveryMode: 'LIVE',
    })
    .expect(400);
  expect(configureDestination).not.toHaveBeenCalled();
});
