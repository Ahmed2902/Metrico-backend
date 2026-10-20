import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../errors/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { billingService } from '../billing/billing.service.js';
import { encryptSecret, decryptSecret } from '../integrations/integration.utils.js';
import { tokenHash, WindsorClient, windsorAccount, windsorAccountId } from './windsor.client.js';
import {
  WINDSOR_ACCOUNT_FIELDS,
  WINDSOR_AD_FIELDS,
  parseWindsorReports,
} from './windsor.reports.js';

const DAY = 86_400_000;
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
            reportingEnabled: c.reportingEnabled,
            lastSyncAt: c.lastSyncAt,
            nextSyncAt: c.nextSyncAt,
            lastError: c.lastError,
          }
        : null,
      capiSupported: false,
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
        reportingEnabled: true,
        nextSyncAt: new Date(),
        syncLeaseUntil: null,
        lastSyncAt: null,
        lastError: null,
      },
    });
    if (!saved.count) throw changed();
    return this.status(storeId);
  }
  async settings(storeId: string, reportingEnabled: boolean) {
    await this.requireAccess(storeId);
    const updated = await prisma.windsorMetaConnection.updateMany({
      where: { storeId, authorizedAt: { not: null }, accountId: { not: null } },
      data: { reportingEnabled },
    });
    if (!updated.count) throw changed();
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
  async sync(storeId: string, manual = false) {
    await this.requireAccess(storeId);
    const c = await prisma.windsorMetaConnection.findUnique({ where: { storeId } });
    if (!c?.authorizedAt || !c.accountId || (!manual && !c.reportingEnabled))
      throw new AppError(
        'Connect Windsor and select an ad account first.',
        409,
        'WINDSOR_ACCOUNT_REQUIRED',
      );
    const now = new Date();
    const lease = await prisma.windsorMetaConnection.updateMany({
      where: {
        storeId,
        revision: c.revision,
        AND: [
          { OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: now } }] },
          {
            OR: [
              { lastAttemptAt: null },
              { lastAttemptAt: { lt: new Date(Date.now() - 3_600_000) } },
            ],
          },
          ...(manual ? [] : [{ nextSyncAt: { lte: now } }]),
        ],
      },
      data: {
        lastAttemptAt: now,
        syncLeaseUntil: new Date(Date.now() + 180_000),
        nextSyncAt: new Date(Date.now() + DAY),
      },
    });
    if (!lease.count)
      throw new AppError(
        'An import is running or was attempted within the last hour.',
        429,
        'WINDSOR_SYNC_COOLDOWN',
      );
    try {
      const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - DAY)
        .toISOString()
        .slice(0, 10);
      const from = new Date(new Date(to).getTime() - ((c.lastSyncAt ? 7 : 28) - 1) * DAY)
        .toISOString()
        .slice(0, 10);
      const client = this.client();
      // Two bounded pulls retain native account/day totals separately from ad/day detail.
      const accountRows = await client.report(c.accountId, WINDSOR_ACCOUNT_FIELDS, from, to);
      const adRows = await client.report(c.accountId, WINDSOR_AD_FIELDS, from, to);
      const rows = parseWindsorReports(c.accountId, accountRows, adRows, from, to);
      await prisma.$transaction(
        async (tx) => {
          const lock = await tx.$queryRaw<
            Array<{ storeId: string }>
          >`SELECT "storeId" FROM "WindsorMetaConnection" WHERE "storeId"=${storeId}::uuid AND "revision"=${c.revision}::uuid AND "authorizedAt" IS NOT NULL FOR UPDATE`;
          if (!lock.length) throw changed();
          const previous = await tx.windsorMetaFact.findFirst({
            where: { storeId, accountId: c.accountId! },
            select: { currency: true },
          });
          if (previous && rows.some((r) => r.currency !== previous.currency))
            throw new AppError(
              'The reporting currency changed. No rows were saved.',
              409,
              'WINDSOR_CURRENCY_CONFLICT',
            );
          for (const row of rows)
            await tx.windsorMetaFact.upsert({
              where: {
                storeId_accountId_level_entityId_reportDate: {
                  storeId,
                  accountId: c.accountId!,
                  level: row.level,
                  entityId: row.entityId,
                  reportDate: row.reportDate,
                },
              },
              create: {
                storeId,
                accountId: c.accountId!,
                ...row,
                metrics: row.metrics as Prisma.InputJsonValue,
                observedAt: now,
              },
              update: { metrics: row.metrics as Prisma.InputJsonValue, observedAt: now },
            });
          await tx.windsorMetaConnection.update({
            where: { storeId },
            data: {
              lastSyncAt: now,
              syncLeaseUntil: null,
              lastError: rows.length
                ? null
                : 'Windsor returned no rows. Advertising activity and metric coverage remain unverified; no historical rows were erased.',
            },
          });
        },
        { timeout: 30_000 },
      );
      return { savedRows: rows.length, ...(await this.status(storeId)) };
    } catch (error) {
      await prisma.windsorMetaConnection.updateMany({
        where: { storeId, revision: c.revision },
        data: {
          syncLeaseUntil: null,
          lastError:
            error instanceof AppError
              ? error.message
              : 'Windsor import failed. No new report snapshot was accepted.',
        },
      });
      throw error;
    }
  }
  async processDue() {
    if (!env.WINDSOR_API_KEY) return;
    const due = await prisma.windsorMetaConnection.findMany({
      where: {
        reportingEnabled: true,
        authorizedAt: { not: null },
        accountId: { not: null },
        nextSyncAt: { lte: new Date() },
        OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: new Date() } }],
      },
      select: { storeId: true },
      take: 3,
      orderBy: { nextSyncAt: 'asc' },
    });
    for (const row of due) {
      try {
        await this.sync(row.storeId);
      } catch {
        await prisma.windsorMetaConnection.updateMany({
          where: { storeId: row.storeId, nextSyncAt: { lte: new Date() } },
          data: { nextSyncAt: new Date(Date.now() + DAY) },
        });
      }
    }
  }
}
export const windsorMetaService = new WindsorMetaService();
