import { afterEach, expect, it, vi } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import { encryptManualMetaCredentials } from '../../../src/modules/meta/shared/meta-credentials.js';
import { computeMetaAppSecretProof } from '../../../src/modules/meta/meta.utils.js';
import { deliverMetaPurchase } from '../../../src/modules/conversion-delivery/providers/meta-conversion.provider.js';
import type { DeliveryClaim } from '../../../src/modules/conversion-delivery/conversion-delivery.types.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('uses the real token and its issuing app proof when a manual reporting connection supplies managed CAPI', async () => {
  const credentials = {
    appId: '123456789',
    appSecret: 'a'.repeat(32),
    accessToken: 'external-token',
  };
  vi.spyOn(prisma.metaConnection, 'findUnique').mockResolvedValue({
    status: 'ACTIVE',
    scopes: ['ads_read', 'ads_management'],
    tokenExpiresAt: null,
    selectedAdAccountIds: ['act_123'],
    accessTokenCiphertext: encryptManualMetaCredentials(credentials),
  } as never);
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ events_received: 1, fbtrace_id: 'receipt' }), { status: 200 }),
    );
  vi.stubGlobal('fetch', fetchMock);
  const beforeSend = vi.fn().mockResolvedValue(undefined);
  const now = new Date();
  await deliverMetaPurchase(
    {
      storeId: 'store-a',
      eventName: 'PURCHASE',
      eventAt: now,
      attributionEventAt: now,
      eventKey: 'test-event',
      shopifyOrderId: 'gid://shopify/Order/1',
      value: '10.00',
      currencyCode: 'USD',
      clickId: 'real-click',
      match: { userAgent: 'Test browser' },
      eventSourceUrl: 'https://store.example/',
      destination: {
        externalId: '123',
        accessTokenCiphertext: null,
        configJson: { authSource: 'META_CONNECTION', adAccountId: 'act_123' },
      },
    } as DeliveryClaim,
    beforeSend,
  );
  const url = new URL(fetchMock.mock.calls[0]![0]);
  expect(url.searchParams.get('access_token')).toBe(credentials.accessToken);
  expect(url.searchParams.get('appsecret_proof')).toBe(
    computeMetaAppSecretProof(credentials.accessToken, credentials.appSecret),
  );
  expect(beforeSend).toHaveBeenCalledOnce();
});
