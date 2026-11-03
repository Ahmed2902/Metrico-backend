import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryClaim } from '../../../src/modules/conversion-delivery/conversion-delivery.types.js';
const m = vi.hoisted(() => ({
  event: vi.fn(),
  store: vi.fn(),
  graphql: vi.fn(),
  token: vi.fn(),
  settings: {
    CONVERSION_RECOVERY_V2_ENABLED: true,
    CONVERSION_RECOVERY_STORE_IDS: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
    SHOPIFY_ENHANCED_MATCHING_APPROVED: true,
    SHOPIFY_ENHANCED_MATCHING_FIELDS: ['email'],
    JWT_ACCESS_SECRET: 'test-recovery-secret-over-thirty-two-characters',
  },
}));
vi.mock('../../../src/config/env.js', () => ({ env: m.settings }));
vi.mock('../../../src/lib/prisma.js', () => ({
  prisma: { storefrontEvent: { findFirst: m.event }, store: { findUnique: m.store } },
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
vi.mock('../../../src/modules/integrations/integration.utils.js', () => ({
  decryptSecret: (s: string) => s,
  encryptSecret: (s: string) => s,
}));
import {
  cartProofHash,
  signCartReceipt,
} from '../../../src/modules/conversion-delivery/cart-recovery.js';
import { enrichConversionSignal } from '../../../src/modules/conversion-delivery/signal-enrichment.service.js';
import { ConversionConsentWithdrawnError } from '../../../src/modules/conversion-delivery/providers/conversion-provider.error.js';
import { sha256 } from '../../../src/modules/conversion-delivery/matching.js';
const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const eventId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const generation = new Date('2026-10-01T00:00:00Z');
const cart = 'canonical-cart-token-12345';
function receipt(overrides: Record<string, unknown> = {}) {
  return signCartReceipt({
    v: 1,
    storeId,
    eventId,
    generation: generation.toISOString(),
    cartHash: cartProofHash(storeId, cart)!,
    expires: Date.now() + 60_000,
    ...overrides,
  });
}
function claim(): DeliveryClaim {
  return {
    storeId,
    sourceOrderId: 'order',
    sourceEventId: eventId,
    sourceGenerationAt: generation,
    shopifyOrderId: 'gid://shopify/Order/1',
    destination: { configJson: { enhancedMatching: true } },
  } as DeliveryClaim;
}
function proof(value = receipt(), token = cart) {
  return {
    order: {
      id: 'gid://shopify/Order/1',
      cartToken: token,
      customAttributes: [{ key: '_metrico_touch', value }],
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  m.settings.CONVERSION_RECOVERY_V2_ENABLED = true;
  m.settings.CONVERSION_RECOVERY_STORE_IDS = [storeId];
  m.settings.SHOPIFY_ENHANCED_MATCHING_APPROVED = true;
  m.event.mockResolvedValue({ shopifyCheckoutToken: null });
  m.store.mockResolvedValue({
    myshopifyDomain: 'shop.myshopify.com',
    shopifyConnection: {
      id: 'connection',
      status: 'ACTIVE',
      installedAt: generation,
      apiVersion: '2026-07',
      scopes: ['read_orders'],
    },
  });
  m.token.mockResolvedValue('private-token');
  m.graphql
    .mockReset()
    .mockResolvedValueOnce(proof())
    .mockResolvedValueOnce({ order: { id: 'gid://shopify/Order/1', email: 'buyer@example.com' } });
});
describe('gated signed-cart recovery matching', () => {
  it('enriches after re-verifying the signed receipt against the canonical Shopify cart', async () => {
    const check = vi.fn().mockResolvedValue(undefined);
    const result = await enrichConversionSignal(claim(), check);
    expect(result.meta?.em).toEqual([sha256('buyer@example.com')]);
    expect(check).toHaveBeenCalledTimes(2);
    expect(m.graphql.mock.calls[0]![0].query).toContain('cartToken customAttributes');
    expect(m.graphql.mock.calls[0]![0].query).not.toContain('email');
    expect(JSON.stringify(result)).not.toContain('buyer@example.com');
  });
  it.each(['disabled', 'not allowlisted', 'unapproved', 'no callback', 'missing event'])(
    'fails closed: %s',
    async (scenario) => {
      if (scenario === 'disabled') m.settings.CONVERSION_RECOVERY_V2_ENABLED = false;
      if (scenario === 'not allowlisted') m.settings.CONVERSION_RECOVERY_STORE_IDS = [];
      if (scenario === 'unapproved') m.settings.SHOPIFY_ENHANCED_MATCHING_APPROVED = false;
      if (scenario === 'missing event') m.event.mockResolvedValue(null);
      expect(
        await enrichConversionSignal(
          claim(),
          scenario === 'no callback' ? undefined : async () => undefined,
        ),
      ).toEqual({});
      expect(m.graphql).not.toHaveBeenCalled();
    },
  );
  it.each([
    'tampered',
    'expired',
    'wrong cart',
    'wrong event',
    'wrong generation',
    'wrong store',
    'duplicate',
    'wrong order',
  ])('rejects %s before reading protected fields', async (scenario) => {
    let value = receipt();
    let token = cart;
    if (scenario === 'tampered') value += 'x';
    if (scenario === 'expired') value = receipt({ expires: Date.now() - 1 });
    if (scenario === 'wrong cart') token = 'different-cart-token-12345';
    if (scenario === 'wrong event')
      value = receipt({ eventId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
    if (scenario === 'wrong generation')
      value = receipt({ generation: '2026-09-01T00:00:00.000Z' });
    if (scenario === 'wrong store')
      value = receipt({ storeId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
    const response = proof(value, token);
    if (scenario === 'duplicate')
      response.order.customAttributes.push({ key: '_metrico_touch', value });
    if (scenario === 'wrong order') response.order.id = 'gid://shopify/Order/2';
    m.graphql.mockReset().mockResolvedValue(response);
    const delivery = claim();
    expect(await enrichConversionSignal(delivery, async () => undefined)).toEqual({});
    expect(delivery.matchingReasonCode).toBe('CHECKOUT_PROOF_UNAVAILABLE');
    expect(m.graphql).toHaveBeenCalledOnce();
  });
  it('honors withdrawal between proof verification and protected access', async () => {
    const denied = new ConversionConsentWithdrawnError();
    const check = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(denied);
    await expect(enrichConversionSignal(claim(), check)).rejects.toBe(denied);
    expect(m.graphql).toHaveBeenCalledOnce();
  });
  it('does not carry an old installation receipt into a reinstalled store', async () => {
    m.store.mockResolvedValueOnce({
      myshopifyDomain: 'shop.myshopify.com',
      shopifyConnection: {
        status: 'ACTIVE',
        installedAt: new Date('2026-11-01'),
        apiVersion: '2026-07',
        scopes: ['read_orders'],
      },
    });
    expect(await enrichConversionSignal(claim(), async () => undefined)).toEqual({});
    expect(m.graphql).not.toHaveBeenCalled();
  });
});
