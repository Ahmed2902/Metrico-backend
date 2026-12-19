import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findConnectionForSync: vi.fn(), requestAdminGraphql: vi.fn(), resolveAccessToken: vi.fn() }));
vi.mock('../../../src/modules/shopify/shopify.repository.js', () => ({ ShopifyRepository: class { findConnectionForSync = mocks.findConnectionForSync; } }));
vi.mock('../../../src/modules/shopify/shared/shopify-api.service.js', () => ({ ShopifyApiService: class { requestAdminGraphql = mocks.requestAdminGraphql; } }));
vi.mock('../../../src/modules/shopify/shared/shopify-auth.service.js', () => ({ ShopifyAuthService: class { resolveAccessToken = mocks.resolveAccessToken; } }));

import { isShopifyDevelopmentStore, resetDevelopmentStoreCache } from '../../../src/modules/shopify/shared/shopify-development-store.js';

const store = { myshopifyDomain: 'x.myshopify.com', shopifyConnection: { id: 'c', status: 'ACTIVE', apiVersion: '2026-07' } };

describe('isShopifyDevelopmentStore', () => {
  beforeEach(() => {
    resetDevelopmentStoreCache();
    vi.clearAllMocks();
    mocks.findConnectionForSync.mockResolvedValue(store);
    mocks.resolveAccessToken.mockResolvedValue('token');
  });

  it('is true for a partner development store and is remembered', async () => {
    mocks.requestAdminGraphql.mockResolvedValue({ shop: { plan: { partnerDevelopment: true } } });
    expect(await isShopifyDevelopmentStore('s1')).toBe(true);
    expect(await isShopifyDevelopmentStore('s1')).toBe(true);
    expect(mocks.requestAdminGraphql).toHaveBeenCalledTimes(1);
  });

  it('is false for a real store', async () => {
    mocks.requestAdminGraphql.mockResolvedValue({ shop: { plan: { partnerDevelopment: false } } });
    expect(await isShopifyDevelopmentStore('s2')).toBe(false);
  });

  it('is false when it cannot be confirmed, and asks again after a minute', async () => {
    let t = 1_000;
    mocks.requestAdminGraphql.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ shop: { plan: { partnerDevelopment: true } } });
    expect(await isShopifyDevelopmentStore('s3', () => t)).toBe(false);
    expect(await isShopifyDevelopmentStore('s3', () => t)).toBe(false);
    t += 61_000;
    expect(await isShopifyDevelopmentStore('s3', () => t)).toBe(true);
  });

  it('is false for an odd answer or a disconnected store', async () => {
    mocks.requestAdminGraphql.mockResolvedValue({ shop: { plan: {} } });
    expect(await isShopifyDevelopmentStore('s4')).toBe(false);
    mocks.findConnectionForSync.mockResolvedValue({ ...store, shopifyConnection: { ...store.shopifyConnection, status: 'DISCONNECTED' } });
    expect(await isShopifyDevelopmentStore('s5')).toBe(false);
  });
});
