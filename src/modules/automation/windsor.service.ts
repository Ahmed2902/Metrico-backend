import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../errors/app-error.js';
import { billingService } from '../billing/billing.service.js';
import { encryptSecret, decryptSecret } from '../integrations/integration.utils.js';
import { tokenHash, WindsorClient, windsorAccount, windsorAccountId } from './windsor.client.js';
const accounts = (value: unknown) => z.array(windsorAccount).parse(value);
const changed = () =>
  new AppError(
    'This connection changed. Refresh and try again.',
    409,
    'WINDSOR_CONNECTION_CHANGED',
  );
export class WindsorMetaService {
  client() {
    if (!env.WINDSOR_API_KEY)
      throw new AppError(
        'Windsor is not configured. The operator must set WINDSOR_API_KEY on the backend.',
        503,
        'WINDSOR_NOT_CONFIGURED',
      );
    return new WindsorClient(env.WINDSOR_API_KEY);
  }
  async requireAccess(storeId: string) {
    const shopify = await prisma.shopifyConnection.findUnique({
      where: { storeId },
      select: { status: true },
    });
    if (shopify?.status !== 'ACTIVE')
      throw new AppError(
        'Reconnect Shopify before using Windsor.',
        403,
        'SHOPIFY_INSTALL_REQUIRED',
      );
    await billingService.requireAdProviderReadOnly(storeId, 'META');
  }
  async status(storeId: string) {
    const c = await prisma.windsorMetaConnection.findUnique({ where: { storeId } });
    return {
      configured: Boolean(env.WINDSOR_API_KEY),
      connection: c
        ? {
            connected: Boolean(c.authorizedAt),
            pending: Boolean(
              c.authorizationTokenCiphertext &&
              !c.authorizedAt &&
              c.authorizationExpiresAt &&
              c.authorizationExpiresAt > new Date(),
            ),
            authorizationExpiresAt: c.authorizationExpiresAt,
            accounts: accounts(c.accounts),
            accountId: c.accountId,
            lastError: c.lastError,
          }
        : null,
      capiSupported: false,
      deliveryMode: 'WINDSOR_DESTINATION' as const,
    };
  }
  async authorize(storeId: string) {
    await this.requireAccess(storeId);
    const link = await this.client().authorize();
    const data = {
      revision: randomUUID(),
      authorizationTokenCiphertext: encryptSecret(link.token),
      authorizationTokenHash: tokenHash(link.token),
      authorizationExpiresAt: new Date(Date.now() + 30 * 60_000),
      lastCheckedAt: null,
      authorizedAt: null,
      accounts: [],
      accountId: null,
      reportingEnabled: false,
      syncLeaseUntil: null,
      lastError: null,
      lastSyncAt: null,
    };
    await prisma.$transaction(async (tx) => {
      // The provider call can outlive a Shopify uninstall. Lock/recheck the
      // installation before storing the new session; later uninstalls acquire
      // the same parent row and the revocation trigger clears this binding.
      const active = await tx.$queryRaw<Array<{ storeId: string }>>`
        SELECT "storeId" FROM "ShopifyConnection" WHERE "storeId"=${storeId}::uuid AND "status"='ACTIVE' FOR SHARE`;
      if (!active.length)
        throw new AppError(
          'Reconnect Shopify before using Windsor.',
          403,
          'SHOPIFY_INSTALL_REQUIRED',
        );
      await tx.windsorMetaConnection.upsert({
        where: { storeId },
        create: { storeId, ...data },
        update: data,
      });
    });
    return { authorizationUrl: link.url, ...(await this.status(storeId)) };
  }
  async complete(storeId: string) {
    await this.requireAccess(storeId);
    const c = await prisma.windsorMetaConnection.findUnique({ where: { storeId } });
    if (c?.authorizedAt) return this.status(storeId);
    if (
      !c?.authorizationTokenCiphertext ||
      !c.authorizationExpiresAt ||
      c.authorizationExpiresAt <= new Date()
    )
      throw new AppError(
        'The connection session expired. Click Connect Meta again.',
        409,
        'WINDSOR_SESSION_EXPIRED',
      );
    const claimed = await prisma.windsorMetaConnection.updateMany({
      where: {
        storeId,
        revision: c.revision,
        OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: new Date(Date.now() - 10_000) } }],
      },
      data: { lastCheckedAt: new Date() },
    });
    if (!claimed.count)
      throw new AppError(
        'Waiting for Windsor. Check again shortly.',
        429,
        'WINDSOR_CHECK_COOLDOWN',
      );
    const allowed = await this.client().linkedAccounts(
      decryptSecret(c.authorizationTokenCiphertext),
    );
    if (!allowed.length) return this.status(storeId);
    const saved = await prisma.windsorMetaConnection.updateMany({
      where: {
        storeId,
        revision: c.revision,
        authorizationTokenHash: c.authorizationTokenHash,
        authorizedAt: null,
      },
      data: { accounts: allowed, authorizedAt: new Date(), lastError: null },
    });
    if (!saved.count) throw changed();
    return this.status(storeId);
  }
  async select(storeId: string, id: string) {
    await this.requireAccess(storeId);
    const c = await prisma.windsorMetaConnection.findUnique({ where: { storeId } });
    const accountId = windsorAccountId.parse(id);
    if (!c?.authorizedAt || !accounts(c.accounts).some((a) => a.id === accountId))
      throw new AppError(
        'Select an account authorized through this store’s own connection link.',
        403,
        'WINDSOR_ACCOUNT_NOT_AUTHORIZED',
      );
    if (c.accountId === accountId) return this.status(storeId);
    const saved = await prisma.windsorMetaConnection.updateMany({
      where: { storeId, revision: c.revision },
      data: {
        accountId,
        revision: randomUUID(),
        reportingEnabled: false,
        syncLeaseUntil: null,
        lastSyncAt: null,
        lastError: null,
      },
    });
    if (!saved.count) throw changed();
    return this.status(storeId);
  }
  async disconnect(storeId: string) {
    await prisma.windsorMetaConnection.updateMany({
      where: { storeId },
      data: {
        revision: randomUUID(),
        authorizationTokenCiphertext: null,
        authorizationTokenHash: null,
        authorizationExpiresAt: null,
        authorizedAt: null,
        accounts: [],
        accountId: null,
        reportingEnabled: false,
        syncLeaseUntil: null,
        lastError: null,
      },
    });
    return this.status(storeId);
  }
}
export const windsorMetaService = new WindsorMetaService();
