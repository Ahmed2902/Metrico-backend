import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ verify: vi.fn(), connection: vi.fn() }));
vi.mock('../../../src/modules/shopify/server-pixel/server-pixel-pubsub.auth.js', () => ({
  verifyServerPixelPushToken: m.verify,
}));
vi.mock('../../../src/lib/prisma.js', () => ({
  prisma: { shopifyConnection: { findUnique: m.connection } },
}));
import { app } from '../../../src/app.js';
import { env } from '../../../src/config/env.js';
import { AppError } from '../../../src/errors/app-error.js';
import { SERVER_PIXEL_PUSH_PATH } from '../../../src/modules/shopify/server-pixel/server-pixel.config.js';
const original = {
  APP_URL: env.APP_URL,
  SHOPIFY_SERVER_PIXELS_APPROVED: env.SHOPIFY_SERVER_PIXELS_APPROVED,
  SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED: env.SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED,
  SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS: env.SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS,
  CONVERSION_RECOVERY_STORE_IDS: env.CONVERSION_RECOVERY_STORE_IDS,
};
const binding = {
  storeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  installedAt: '2026-11-01T00:00:00Z',
  subscription: 'projects/metrico-pilot/subscriptions/store-pixel',
  serviceAccountEmail: 'pixel-push@metrico-pilot.iam.gserviceaccount.com',
  serviceAccountSubject: '123456789012345678901',
};
const path = SERVER_PIXEL_PUSH_PATH + '/' + binding.storeId;
const message = () => ({
  subscription: binding.subscription,
  message: {
    messageId: '12345',
    publishTime: new Date().toISOString(),
    data: Buffer.from('{"customer":"never-return-customer","consent":true}').toString('base64'),
    attributes: { trusted: 'true', token: 'never-return-token' },
  },
});
const fetchMock = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(env, {
    APP_URL: 'https://api.example.test',
    SHOPIFY_SERVER_PIXELS_APPROVED: true,
    SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED: true,
    SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS: [binding],
    CONVERSION_RECOVERY_STORE_IDS: [binding.storeId],
  });
  m.verify.mockResolvedValue(undefined);
  m.connection.mockResolvedValue({
    status: 'ACTIVE',
    installedAt: new Date(binding.installedAt),
    scopes: ['read_pixels', 'read_customer_events', 'read_server_pixels', 'write_server_pixels'],
  });
  fetchMock.mockImplementation(async (url: string) => {
    if (url !== env.REDIS_REST_URL) throw new Error('Unexpected external call');
    return new Response(JSON.stringify({ result: [1, 60_000] }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  Object.assign(env, original);
  vi.unstubAllGlobals();
});
describe('hidden server-pixel route in the real app', () => {
  it('rejects unsupported methods and paths before any global body parser or network access', async () => {
    await request(app)
      .get(path)
      .set('Content-Type', 'application/json')
      .send('{never-return-secret')
      .expect(404);
    await request(app)
      .post(path + '/extra')
      .set('Content-Type', 'application/json')
      .send('{never-return-secret')
      .expect(404);
    expect(m.verify).not.toHaveBeenCalled();
    expect(m.connection).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(['SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED', 'SHOPIFY_SERVER_PIXELS_APPROVED'] as const)(
    'returns 404 before parsing or network/database access with %s=false',
    async (flag) => {
      env[flag] = false;
      await request(app)
        .post(path)
        .set('Content-Type', 'application/json')
        .send('{not-json never-return-secret')
        .expect(404);
      expect(m.verify).not.toHaveBeenCalled();
      expect(m.connection).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it('hides non-allowlisted stores and rejects missing bindings before authentication', async () => {
    env.CONVERSION_RECOVERY_STORE_IDS = [];
    await request(app).post(path).send(message()).expect(404);
    env.CONVERSION_RECOVERY_STORE_IDS = [binding.storeId];
    env.SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS = [];
    await request(app).post(path).send(message()).expect(503);
    expect(m.verify).not.toHaveBeenCalled();
    expect(m.connection).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('authenticates before parsing invalid JSON or reading store data', async () => {
    m.verify.mockRejectedValue(
      new AppError('Push authentication failed', 401, 'SERVER_PIXEL_PUSH_UNAUTHORIZED'),
    );
    const response = await request(app)
      .post(path)
      .set('Content-Type', 'application/json')
      .send('{never-return-secret')
      .expect(401);
    expect(m.connection).not.toHaveBeenCalled();
    expect(JSON.stringify(response.body)).not.toContain('never-return');
  });
  it('uses a fixed configured audience even when the request Host is forged', async () => {
    const response = await request(app)
      .post(path)
      .set('Host', 'attacker.example')
      .set('Authorization', 'Bearer never-return-token')
      .send(message())
      .expect(503);
    expect(m.verify).toHaveBeenCalledWith(
      'Bearer never-return-token',
      binding,
      'https://api.example.test' + path,
    );
    expect(response.body.error.code).toBe('SERVER_PIXEL_EVENT_CONTRACT_UNAVAILABLE');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(response.body)).not.toContain('never-return');
    expect(m.connection).toHaveBeenCalledOnce();
  });
  it('does not acknowledge repeated authenticated deliveries or send/store opaque customer data', async () => {
    const body = message();
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await request(app).post(path).send(body).expect(503);
      expect(response.body.error.code).toBe('SERVER_PIXEL_EVENT_CONTRACT_UNAVAILABLE');
    }
    expect(fetchMock.mock.calls.every(([url]) => url === env.REDIS_REST_URL)).toBe(true);
    expect(Object.keys(m.connection.mock.calls[0]![0].select)).toEqual([
      'status',
      'installedAt',
      'scopes',
    ]);
  });
  it('blocks an old installation even with a valid transport token', async () => {
    m.connection.mockResolvedValue({ status: 'ACTIVE', installedAt: new Date(), scopes: [] });
    const response = await request(app).post(path).send(message()).expect(503);
    expect(response.body.error.code).toBe('SERVER_PIXEL_INSTALLATION_UNAVAILABLE');
  });
  it('sanitizes malformed/oversized JSON before global error logging', async () => {
    const malformed = await request(app)
      .post(path)
      .set('Content-Type', 'application/json')
      .send('{never-return-secret')
      .expect(400);
    expect(malformed.body.error.code).toBe('SERVER_PIXEL_ENVELOPE_INVALID');
    const oversized = await request(app)
      .post(path)
      .send({ body: 'never-return-secret'.repeat(20_000) })
      .expect(413);
    expect(oversized.body.error.code).toBe('SERVER_PIXEL_ENVELOPE_TOO_LARGE');
    expect(m.connection).not.toHaveBeenCalled();
    expect(JSON.stringify([malformed.body, oversized.body])).not.toContain('never-return');
  });
  it('rejects non-JSON and unsupported compression', async () => {
    await request(app)
      .post(path)
      .set('Content-Type', 'text/plain')
      .send('never-return-secret')
      .expect(415);
    const response = await request(app)
      .post(path)
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .send('{}')
      .expect(400);
    expect(response.body.error.code).toBe('SERVER_PIXEL_ENVELOPE_INVALID');
    expect(m.connection).not.toHaveBeenCalled();
  });
  it('fails closed if the rate limiter cannot verify the request budget', async () => {
    fetchMock.mockRejectedValue(new Error('never-return-private-redis-message'));
    const response = await request(app).post(path).send(message()).expect(503);
    expect(response.body.error.code).toBe('RATE_LIMIT_UNAVAILABLE');
    expect(m.verify).not.toHaveBeenCalled();
    expect(JSON.stringify(response.body)).not.toContain('never-return');
  });
});
