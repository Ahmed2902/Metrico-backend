import { beforeEach, describe, expect, it, vi } from 'vitest';
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const m = vi.hoisted(() => ({
  connection: vi.fn(),
  pixel: vi.fn(),
  destinations: vi.fn(),
  order: vi.fn(),
  deliveries: vi.fn(),
  candidates: vi.fn(),
  graphql: vi.fn(),
  token: vi.fn(),
  settings: {
    CONVERSION_RECOVERY_PREVIEW_ENABLED: false,
    CONVERSION_RECOVERY_V2_ENABLED: false,
    CONVERSION_RECOVERY_STORE_IDS: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
    CONVERSION_DELIVERY_ENABLED: true,
    SHOPIFY_SERVER_PIXELS_APPROVED: false,
    SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED: false,
    SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS: [],
    SHOPIFY_ENHANCED_MATCHING_APPROVED: false,
    SHOPIFY_ENHANCED_MATCHING_FIELDS: ['email'],
  },
}));
vi.mock('../../../src/config/env.js', () => ({ env: m.settings }));
vi.mock('../../../src/lib/prisma.js', () => ({
  prisma: {
    shopifyConnection: { findUnique: m.connection },
    pixelInstallation: { findUnique: m.pixel },
    conversionDestination: { findMany: m.destinations },
    order: { findFirst: m.order },
    conversionDelivery: { findMany: m.deliveries },
  },
}));
vi.mock('../../../src/modules/conversion-delivery/conversion-delivery.repository.js', () => ({
  ConversionDeliveryRepository: class {
    findPurchaseCandidates = m.candidates;
  },
}));
vi.mock('../../../src/modules/shopify/shopify.repository.js', () => ({
  ShopifyRepository: class {},
}));
vi.mock('../../../src/modules/shopify/shared/shopify-api.service.js', () => ({
  ShopifyApiService: class {
    requestAdminGraphql = m.graphql;
  },
}));
vi.mock('../../../src/modules/shopify/shared/shopify-auth.service.js', () => ({
  ShopifyAuthService: class {
    resolveAccessToken = m.token;
  },
}));
import {
  recoveryReadiness,
  purchaseRecoveryPreview,
} from '../../../src/modules/conversion-delivery/recovery-preview.js';
import { recoveryEnabled } from '../../../src/modules/conversion-delivery/recovery-policy.js';
const installedAt = new Date(Date.now() - 86400_000);
const scopes = [
  'read_orders',
  'read_pixels',
  'write_pixels',
  'read_customer_events',
  'read_server_pixels',
  'write_server_pixels',
];
beforeEach(() => {
  vi.clearAllMocks();
  m.settings.CONVERSION_RECOVERY_PREVIEW_ENABLED = false;
  m.settings.CONVERSION_RECOVERY_V2_ENABLED = false;
  m.settings.CONVERSION_RECOVERY_STORE_IDS = [id];
  m.settings.SHOPIFY_SERVER_PIXELS_APPROVED = false;
  m.connection.mockResolvedValue({
    status: 'ACTIVE',
    installedAt,
    scopes,
    id: 'c',
    apiVersion: '2026-07',
    store: { myshopifyDomain: 'shop.myshopify.com' },
  });
  m.pixel.mockResolvedValue({ status: 'ACTIVE', lastEventAt: new Date() });
  m.destinations.mockResolvedValue([
    {
      id: 'd',
      provider: 'META',
      status: 'ACTIVE',
      accessTokenCiphertext: 'never-return-this',
      configJson: { deliveryMode: 'SHADOW' },
    },
  ]);
  m.graphql.mockResolvedValue({ serverPixel: { status: 'CONNECTED' } });
  m.token.mockResolvedValue('never-return-token');
  m.candidates.mockResolvedValue([]);
  m.deliveries.mockResolvedValue([]);
  m.order.mockResolvedValue({
    id: 'o',
    isTest: false,
    cancelledAt: null,
    sourceName: 'web',
    isB2B: false,
    processedAt: new Date(),
    shopifyCreatedAt: new Date(),
    purchaseFacts: null,
  });
});
describe('hidden recovery diagnostics', () => {
  it('performs no reads with preview disabled or a non-allowlisted store', async () => {
    await expect(recoveryReadiness(id)).rejects.toMatchObject({ statusCode: 404 });
    m.settings.CONVERSION_RECOVERY_PREVIEW_ENABLED = true;
    await expect(recoveryReadiness('other-store')).rejects.toMatchObject({ statusCode: 404 });
    expect(m.connection).not.toHaveBeenCalled();
    expect(m.graphql).not.toHaveBeenCalled();
  });
  it('keeps rollout opt-in at both global and store levels', () => {
    expect(recoveryEnabled(id)).toBe(false);
    m.settings.CONVERSION_RECOVERY_V2_ENABLED = true;
    expect(recoveryEnabled(id)).toBe(true);
    expect(recoveryEnabled('other')).toBe(false);
  });
  it('reports the approval dependency without requesting Shopify access or exposing secrets', async () => {
    m.settings.CONVERSION_RECOVERY_PREVIEW_ENABLED = true;
    const result = await recoveryReadiness(id);
    expect(result.serverPixels).toMatchObject({
      status: 'APPROVAL_REQUIRED',
      ingestionReady: false,
    });
    expect(result.destinations[0]).toMatchObject({ credentialConfigured: true, mode: 'SHADOW' });
    expect(JSON.stringify(result)).not.toContain('never-return');
    expect(m.graphql).not.toHaveBeenCalled();
  });
  it('does not query server pixels when scopes are missing', async () => {
    m.settings.CONVERSION_RECOVERY_PREVIEW_ENABLED = true;
    m.settings.SHOPIFY_SERVER_PIXELS_APPROVED = true;
    m.connection.mockResolvedValue({ status: 'ACTIVE', scopes: ['read_orders'] });
    expect((await recoveryReadiness(id)).serverPixels.status).toBe('SCOPES_REQUIRED');
    expect(m.graphql).not.toHaveBeenCalled();
  });
  it('checks approved access read-only and never mistakes a connected pixel for an implemented transport', async () => {
    m.settings.CONVERSION_RECOVERY_PREVIEW_ENABLED = true;
    m.settings.SHOPIFY_SERVER_PIXELS_APPROVED = true;
    expect((await recoveryReadiness(id)).serverPixels).toMatchObject({
      status: 'CONNECTED',
      ingestionReady: false,
    });
    expect(m.graphql.mock.calls[0]![0].query).not.toContain('mutation');
  });
  it('sanitizes external permission failures', async () => {
    m.settings.CONVERSION_RECOVERY_PREVIEW_ENABLED = true;
    m.settings.SHOPIFY_SERVER_PIXELS_APPROVED = true;
    m.graphql.mockRejectedValue(new Error('never-return-token'));
    const result = await recoveryReadiness(id);
    expect(result.serverPixels.status).toBe('ACCESS_CHECK_FAILED');
    expect(JSON.stringify(result)).not.toContain('never-return');
  });
  it('scopes orders to the requested store and does not infer consent from an order', async () => {
    m.settings.CONVERSION_RECOVERY_PREVIEW_ENABLED = true;
    const result = await purchaseRecoveryPreview(id, 'o');
    expect(m.order.mock.calls[0]![0].where).toEqual({ id: 'o', storeId: id });
    expect(result).toMatchObject({
      candidateFound: false,
      eligibility: 'CHECKOUT_LINK_UNAVAILABLE',
      evidence: { linkedAndPermitted: false },
    });
    expect(result.channels.every((c) => c.platformMatch === 'NOT_VERIFIED')).toBe(true);
    m.order.mockResolvedValue(null);
    await expect(purchaseRecoveryPreview(id, 'foreign')).rejects.toMatchObject({ statusCode: 404 });
  });
  it('separates consented source eligibility from provider matching and attribution', async () => {
    m.settings.CONVERSION_RECOVERY_PREVIEW_ENABLED = true;
    m.candidates.mockResolvedValue([
      {
        sourceEventId: 'e',
        routing: { reason: 'PAID_TOUCH_FOUND', eligibleProviders: ['TIKTOK'] },
      },
    ]);
    const result = await purchaseRecoveryPreview(id, 'o');
    expect(result.channels.find((c) => c.provider === 'TIKTOK')).toMatchObject({
      paidTouchEligible: true,
      platformMatch: 'NOT_VERIFIED',
      attribution: 'NOT_VERIFIED',
    });
    expect(result.channels.find((c) => c.provider === 'META')?.paidTouchEligible).toBe(false);
  });
});
