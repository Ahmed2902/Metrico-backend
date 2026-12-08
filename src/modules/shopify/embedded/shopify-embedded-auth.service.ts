import type { StoreRoleClaim } from '../../../types/auth.js';
import { env } from '../../../config/env.js';
import { AppError } from '../../../errors/app-error.js';
import { invalidateStoreDecisionCaches } from '../../../lib/store-decision-cache.js';
import { billingService, type BillingService } from '../../billing/index.js';
import { encryptSecret } from '../../integrations/index.js';
import { ShopifyRepository } from '../shopify.repository.js';
import { ShopifyApiService } from '../shared/shopify-api.service.js';
import { normalizeShopDomain } from '../shopify.utils.js';
import {
  shopifyEmbeddedAuthRepository,
  type EmbeddedOfflineCredentials,
  type ShopifyEmbeddedAuthRepository,
} from './shopify-embedded-auth.repository.js';
import type { ShopifyOnlineAccessTokenResponse } from './shopify-embedded.schema.js';
import { verifyShopifyIdToken } from './shopify-id-token.js';
import {
  shopifyTokenExchangeService,
  type ShopifyTokenExchangeService,
} from './shopify-token-exchange.service.js';

export type ShopifyEmbeddedSession = {
  source: 'SHOPIFY';
  userId: string;
  storeId: string;
  shop: string;
  shopifyUserId: string;
  role: StoreRoleClaim;
  storeAccess: Array<{ storeId: string; role: StoreRoleClaim }>;
};

function offlineCredentials(input: {
  access_token: string;
  scope: string;
  expires_in: number;
  refresh_token: string;
  refresh_token_expires_in: number;
}): EmbeddedOfflineCredentials {
  const now = Date.now();
  return {
    accessTokenCiphertext: encryptSecret(input.access_token),
    accessTokenExpiresAt: new Date(now + input.expires_in * 1000),
    refreshTokenCiphertext: encryptSecret(input.refresh_token),
    refreshTokenExpiresAt: new Date(now + input.refresh_token_expires_in * 1000),
    scopes: input.scope
      .split(',')
      .map((scope) => scope.trim())
      .filter(Boolean),
  };
}

/** Someone the store's Owner or an Admin removed, or left out after a downgrade, cannot open the store, whatever Shopify says. */
function assertNotDisabled(disabled: boolean) {
  if (disabled) {
    throw new AppError('Your access to this store was removed. Ask the store owner to restore it.', 403, 'MEMBER_DISABLED');
  }
}

export class ShopifyEmbeddedAuthService {
  private readonly apiService: ShopifyApiService;

  constructor(
    private readonly repository: ShopifyEmbeddedAuthRepository = shopifyEmbeddedAuthRepository,
    private readonly tokenExchange: ShopifyTokenExchangeService = shopifyTokenExchangeService,
    private readonly billing: BillingService = billingService,
  ) {
    this.apiService = new ShopifyApiService(new ShopifyRepository());
  }

  async authenticate(
    idToken: string,
    options: { refreshIdentity?: boolean } = {},
  ): Promise<ShopifyEmbeddedSession> {
    const tokenContext = await verifyShopifyIdToken(idToken);
    const existingStore = await this.repository.findStoreByShop(tokenContext.shop);

    // Every embedded bootstrap verifies the installation remotely, even while a delayed
    // uninstall webhook still leaves the previous connection ACTIVE. Ordinary authenticated
    // reads retain their identity fast path after that bootstrap.
    if (existingStore?.shopifyConnection?.status === 'ACTIVE' && !options.refreshIdentity) {
      const identity = await this.repository.findIdentity(
        existingStore.id,
        tokenContext.shopifyUserId,
      );
      if (identity) {
        assertNotDisabled(identity.disabled);
        await this.billing.ensureSubscription(existingStore.id);
        return this.session({
          storeId: existingStore.id,
          userId: identity.userId,
          role: identity.role,
          shop: tokenContext.shop,
          shopifyUserId: tokenContext.shopifyUserId,
        });
      }
    }

    // New install/reinstall or the first time this Shopify staff member opens Metrico. The offline
    // token belongs to the shop and powers background work; the online token is used only to map
    // this authenticated Shopify staff identity into Metrico's existing membership boundary.
    const offline = await this.tokenExchange.exchangeOffline(tokenContext.shop, idToken);
    const online = await this.tokenExchange.exchangeOnline(tokenContext.shop, idToken);
    this.assertSameShopifyUser(online, tokenContext.shopifyUserId);

    // Capture the beginning of the successful remote proof, not the later database-write time.
    // An uninstall that happens during/after this request must still invalidate the connection.
    const verifiedAt = new Date();
    const [profile, installationId] = await Promise.all([
      this.apiService.fetchShopProfile(
        tokenContext.shop,
        offline.access_token,
        env.SHOPIFY_API_VERSION,
      ),
      this.apiService.fetchCurrentInstallationId(
        tokenContext.shop,
        offline.access_token,
        env.SHOPIFY_API_VERSION,
      ),
    ]);
    const canonicalShop = normalizeShopDomain(profile.myshopifyDomain);
    if (canonicalShop !== tokenContext.shop) {
      throw new AppError(
        'Shopify returned a different shop identity during token exchange',
        401,
        'SHOP_IDENTITY_MISMATCH',
      );
    }

    const provisioned = await this.repository.provision({
      shop: canonicalShop,
      shopifyUserId: tokenContext.shopifyUserId,
      profile,
      associatedUser: online.associated_user,
      apiVersion: env.SHOPIFY_API_VERSION,
      credentials: { ...offlineCredentials(offline), verifiedAt, installationId },
    });

    assertNotDisabled(provisioned.disabled);
    await invalidateStoreDecisionCaches(provisioned.storeId);
    await this.billing.ensureSubscription(provisioned.storeId);

    return this.session({
      ...provisioned,
      shop: canonicalShop,
      shopifyUserId: tokenContext.shopifyUserId,
    });
  }

  private assertSameShopifyUser(online: ShopifyOnlineAccessTokenResponse, shopifyUserId: string) {
    if (String(online.associated_user.id) !== shopifyUserId) {
      throw new AppError(
        'Shopify returned a different staff identity during token exchange',
        401,
        'SHOPIFY_USER_IDENTITY_MISMATCH',
      );
    }
  }

  private session(input: {
    storeId: string;
    userId: string;
    role: StoreRoleClaim;
    shop: string;
    shopifyUserId: string;
  }): ShopifyEmbeddedSession {
    return {
      source: 'SHOPIFY',
      userId: input.userId,
      storeId: input.storeId,
      shop: input.shop,
      shopifyUserId: input.shopifyUserId,
      role: input.role,
      storeAccess: [{ storeId: input.storeId, role: input.role }],
    };
  }
}

export const shopifyEmbeddedAuthService = new ShopifyEmbeddedAuthService();
