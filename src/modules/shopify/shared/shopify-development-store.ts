import { AppError } from '../../../errors/app-error.js';
import { ShopifyRepository } from '../shopify.repository.js';
import { ShopifyApiService } from './shopify-api.service.js';
import { ShopifyAuthService } from './shopify-auth.service.js';

const repository = new ShopifyRepository();
const api = new ShopifyApiService(repository);
const auth = new ShopifyAuthService(repository, api);

export async function verifyShopifyDevelopmentStore(storeId: string, shopId: string): Promise<boolean> {
  const store = await repository.findConnectionForSync(storeId);
  const connection = store?.shopifyConnection;
  if (!store || !connection || connection.status !== 'ACTIVE') {
    throw new AppError('Reopen Metrico in Shopify to verify this development store.',
      503, 'SHOPIFY_BILLING_UNAVAILABLE');
  }
  const accessToken = await auth.resolveAccessToken(store.myshopifyDomain, connection);
  const data = await api.requestAdminGraphql<{ shop: { id: string; plan: { partnerDevelopment: boolean } } }>({
    shop: store.myshopifyDomain, connectionId: connection.id, accessToken,
    apiVersion: connection.apiVersion,
    query: `query BillingDevelopmentStore { shop { id plan { partnerDevelopment } } }`,
  });
  if (data.shop?.id !== shopId || typeof data.shop.plan?.partnerDevelopment !== 'boolean') {
    throw new AppError('Shopify development-store status could not be verified.',
      503, 'SHOPIFY_BILLING_UNAVAILABLE');
  }
  return data.shop.plan.partnerDevelopment;
}

const STATUS_TTL_MS = 6 * 60 * 60_000;
const FAILURE_TTL_MS = 60_000;
const statusCache = new Map<string, { value: boolean; expiresAt: number }>();

/**
 * Whether this store is a Shopify development store, for deciding if demo data may be offered. Read from Shopify and
 * remembered for hours. Anything that cannot be confirmed (not connected, Shopify unreachable, odd answer) is false,
 * so a real store is never treated as a development store.
 */
export async function isShopifyDevelopmentStore(storeId: string, now: () => number = Date.now): Promise<boolean> {
  const cached = statusCache.get(storeId);
  if (cached && cached.expiresAt > now()) return cached.value;
  let value = false;
  let ttl = FAILURE_TTL_MS;
  try {
    const store = await repository.findConnectionForSync(storeId);
    const connection = store?.shopifyConnection;
    if (store && connection && connection.status === 'ACTIVE') {
      const accessToken = await auth.resolveAccessToken(store.myshopifyDomain, connection);
      const data = await api.requestAdminGraphql<{ shop?: { plan?: { partnerDevelopment?: unknown } } }>({
        shop: store.myshopifyDomain, connectionId: connection.id, accessToken, apiVersion: connection.apiVersion,
        query: `query DevelopmentStoreStatus { shop { plan { partnerDevelopment } } }`,
      });
      const flag = data.shop?.plan?.partnerDevelopment;
      if (typeof flag === 'boolean') {
        value = flag;
        ttl = STATUS_TTL_MS;
      }
    }
  } catch {
    // Unconfirmed: treated as a real store for now and asked again shortly.
  }
  statusCache.set(storeId, { value, expiresAt: now() + ttl });
  return value;
}

/** Test hook: forget remembered answers. */
export function resetDevelopmentStoreCache() {
  statusCache.clear();
}
