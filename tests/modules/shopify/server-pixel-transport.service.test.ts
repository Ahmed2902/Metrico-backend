import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerPixelBinding } from '../../../src/modules/shopify/server-pixel/server-pixel.config.js';
const m = vi.hoisted(() => ({
  connection: vi.fn(),
  settings: {
    APP_URL: 'https://api.example.test',
    SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED: false,
    SHOPIFY_SERVER_PIXELS_APPROVED: false,
    CONVERSION_RECOVERY_STORE_IDS: [] as string[],
    SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS: [] as ServerPixelBinding[],
  },
}));
vi.mock('../../../src/config/env.js', () => ({ env: m.settings }));
vi.mock('../../../src/lib/prisma.js', () => ({
  prisma: { shopifyConnection: { findUnique: m.connection } },
}));
import {
  checkServerPixelInstallation,
  requireServerPixelBinding,
  serverPixelAudience,
  serverPixelTransportReadiness,
  validateServerPixelEnvelope,
} from '../../../src/modules/shopify/server-pixel/server-pixel-transport.service.js';
import { serverPixelBindingsSchema } from '../../../src/modules/shopify/server-pixel/server-pixel.config.js';
const binding = {
  storeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  installedAt: '2026-11-01T00:00:00Z',
  subscription: 'projects/metrico-pilot/subscriptions/store-pixel',
  serviceAccountEmail: 'pixel-push@metrico-pilot.iam.gserviceaccount.com',
  serviceAccountSubject: '123456789012345678901',
};
const now = new Date('2026-11-03T12:00:00Z');
const envelope = () => ({
  subscription: binding.subscription,
  message: {
    messageId: '12345',
    publishTime: now.toISOString(),
    data: Buffer.from('opaque fixture').toString('base64'),
  },
});
beforeEach(() => {
  vi.clearAllMocks();
  m.settings.APP_URL = 'https://api.example.test';
  m.settings.SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED = false;
  m.settings.SHOPIFY_SERVER_PIXELS_APPROVED = false;
  m.settings.CONVERSION_RECOVERY_STORE_IDS = [binding.storeId];
  m.settings.SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS = [binding];
  m.connection.mockResolvedValue({
    status: 'ACTIVE',
    installedAt: new Date(binding.installedAt),
    scopes: ['read_pixels', 'read_customer_events', 'read_server_pixels', 'write_server_pixels'],
  });
});
describe('server-pixel transport contract boundaries', () => {
  it('requires approval, enabled transport, a store allowlist and a binding', () => {
    expect(() => requireServerPixelBinding(binding.storeId)).toThrow();
    m.settings.SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED = true;
    expect(() => requireServerPixelBinding(binding.storeId)).toThrow();
    m.settings.SHOPIFY_SERVER_PIXELS_APPROVED = true;
    expect(requireServerPixelBinding(binding.storeId)).toEqual(binding);
    expect(() => requireServerPixelBinding('foreign-store')).toThrow();
    m.settings.SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS = [];
    expect(() => requireServerPixelBinding(binding.storeId)).toThrow();
    expect(m.connection).not.toHaveBeenCalled();
  });
  it('never reports transport configuration as event-ingestion readiness', () => {
    expect(
      serverPixelTransportReadiness(binding.storeId, new Date(binding.installedAt)),
    ).toMatchObject({
      bindingConfigured: true,
      installationBound: true,
      eventContractImplemented: false,
      acceptingEvents: false,
    });
    expect(serverPixelTransportReadiness(binding.storeId, now).installationBound).toBe(false);
  });
  it('uses the fixed HTTPS endpoint as audience, independent of request hosts', () => {
    expect(serverPixelAudience(binding.storeId)).toBe(
      'https://api.example.test/v1/integrations/shopify/server-pixel/pubsub/' + binding.storeId,
    );
    for (const url of ['http://api.example.test', 'https://user:secret@api.example.test']) {
      m.settings.APP_URL = url;
      expect(() => serverPixelAudience(binding.storeId)).toThrow();
    }
  });
  it('validates the documented Pub/Sub wrapper and consistent snake-case aliases without interpreting event data', () => {
    const body = envelope();
    expect(() => validateServerPixelEnvelope(body, binding, now)).not.toThrow();
    expect(() =>
      validateServerPixelEnvelope(
        {
          ...body,
          deliveryAttempt: 3,
          message: {
            ...body.message,
            message_id: body.message.messageId,
            publish_time: body.message.publishTime,
            attributes: { arbitrary: 'untrusted; never authorizes consent' },
          },
        },
        binding,
        now,
      ),
    ).not.toThrow();
    const { messageId, publishTime, ...rest } = body.message;
    expect(() =>
      validateServerPixelEnvelope(
        { ...body, message: { ...rest, message_id: messageId, publish_time: publishTime } },
        binding,
        now,
      ),
    ).not.toThrow();
  });
  it.each([
    { messageId: undefined },
    { publishTime: undefined },
    { message_id: '54321' },
    { publish_time: '2026-11-03T11:00:00Z' },
    { publishTime: '2026-10-31T23:59:59Z' },
    { publishTime: '2026-11-03T12:02:00Z' },
    { data: '!invalid!' },
    { data: 'Zg=' },
    { data: 'Zh==' },
    { data: 'YQ=='.repeat(50_000) },
  ])('rejects stale, inconsistent or invalid wrappers: %j', (changes) => {
    const body = envelope();
    expect(() =>
      validateServerPixelEnvelope(
        { ...body, message: { ...body.message, ...changes } },
        binding,
        now,
      ),
    ).toThrow();
  });
  it('rejects foreign subscriptions and ignores caller claims of trusted origin', () => {
    expect(() =>
      validateServerPixelEnvelope(
        { ...envelope(), subscription: 'projects/foreign/subscriptions/source', trusted: true },
        binding,
        now,
      ),
    ).toThrow();
  });
  it.each([null, { status: 'DISCONNECTED' }, { installedAt: now }, { scopes: ['read_orders'] }])(
    'requires the same active approved installation: %j',
    async (override) => {
      if (override === null) m.connection.mockResolvedValue(null);
      else
        m.connection.mockResolvedValue({
          status: 'ACTIVE',
          installedAt: new Date(binding.installedAt),
          scopes: [
            'read_pixels',
            'read_customer_events',
            'read_server_pixels',
            'write_server_pixels',
          ],
          ...override,
        });
      await expect(checkServerPixelInstallation(binding)).rejects.toMatchObject({
        code: 'SERVER_PIXEL_INSTALLATION_UNAVAILABLE',
      });
      expect(m.connection).toHaveBeenCalledWith(
        expect.objectContaining({ where: { storeId: binding.storeId } }),
      );
    },
  );
  it('accepts only the current approved installation at the access-check layer', async () => {
    await expect(checkServerPixelInstallation(binding)).resolves.toBeUndefined();
  });
  it('parses empty defaults and rejects ambiguous operator bindings', () => {
    expect(serverPixelBindingsSchema.parse(undefined)).toEqual([]);
    expect(serverPixelBindingsSchema.parse(JSON.stringify([binding]))).toEqual([binding]);
    for (const value of [
      'not-json',
      '{}',
      JSON.stringify([{ ...binding, extra: true }]),
      JSON.stringify([binding, binding]),
      JSON.stringify([
        binding,
        {
          ...binding,
          storeId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          subscription: binding.subscription + '-other',
        },
      ]),
    ]) {
      expect(() => serverPixelBindingsSchema.parse(value)).toThrow();
    }
  });
});
