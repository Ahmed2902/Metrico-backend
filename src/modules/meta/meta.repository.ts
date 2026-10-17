import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { advertisingWriteRepository } from '../advertising/advertising-write.repository.js';
import { enqueueMetaHierarchyPixelRepairs } from '../pixel/pixel-source-invalidation.js';
import type { MetaAdAccountAsset } from './meta.types.js';

const adAccountSelect = {
  id: true,
  metaAccountId: true,
  name: true,
  status: true,
  currency: true,
  timezoneName: true,
  lastSyncedAt: true,
} satisfies Prisma.MetaAdAccountSelect;

const connectionSelect = {
  id: true,
  storeId: true,
  status: true,
  metaUserId: true,
  metaBusinessId: true,
  selectedAdAccountIds: true,
  selectedCatalogIds: true,
  tokenExpiresAt: true,
  scopes: true,
  apiVersion: true,
  lastSyncedAt: true,
  adAccounts: { select: adAccountSelect },
} satisfies Prisma.MetaConnectionSelect;

export class MetaRepository {
  findMembership(userId: string, storeId: string) {
    return prisma.storeMembership.findUnique({
      where: { userId_storeId: { userId, storeId } },
      select: { role: true },
    });
  }

  upsertConnection(input: {
    storeId: string;
    metaUserId: string;
    accessTokenCiphertext: string;
    tokenExpiresAt: Date | null;
    scopes: string[];
    apiVersion: string;
    resetAssets?: boolean;
  }) {
    const data = {
      status: 'ACTIVE' as const,
      metaUserId: input.metaUserId,
      accessTokenCiphertext: input.accessTokenCiphertext,
      tokenExpiresAt: input.tokenExpiresAt,
      scopes: input.scopes,
      apiVersion: input.apiVersion,
    };
    const query = {
      where: { storeId: input.storeId },
      create: { storeId: input.storeId, ...data },
      update: {
        ...data,
        ...(input.resetAssets
          ? {
              metaBusinessId: null,
              selectedAdAccountIds: [],
              selectedCatalogIds: [],
              lastSyncedAt: null,
            }
          : {}),
      },
      select: {
        id: true,
        storeId: true,
        metaUserId: true,
        metaBusinessId: true,
        selectedAdAccountIds: true,
        selectedCatalogIds: true,
        scopes: true,
        apiVersion: true,
        tokenExpiresAt: true,
      },
    } satisfies Prisma.MetaConnectionUpsertArgs;
    if (!input.resetAssets) return prisma.metaConnection.upsert(query);
    return prisma.$transaction(async (tx) => {
      const connection = await tx.metaConnection.upsert(query);
      // A replacement identity must not keep sending to the previous identity's pixel.
      await tx.conversionDestination.updateMany({
        where: { storeId: input.storeId, provider: 'META' },
        data: { status: 'DISABLED', accessTokenCiphertext: null },
      });
      await enqueueMetaHierarchyPixelRepairs(input.storeId, tx);
      return connection;
    });
  }

  findConnectionForStore(storeId: string) {
    return prisma.metaConnection.findUnique({
      where: { storeId },
      select: { ...connectionSelect, accessTokenCiphertext: true },
    });
  }

  markConnectionReauthRequired(connectionId: string) {
    return prisma.metaConnection.updateMany({
      where: { id: connectionId, status: 'ACTIVE' },
      data: { status: 'REAUTH_REQUIRED' },
    });
  }

  async markConnectionSynced(connectionId: string, syncedAt = new Date()) {
    return prisma.$transaction(async (tx) => {
      const connection = await tx.metaConnection.update({
        where: { id: connectionId },
        data: { lastSyncedAt: syncedAt },
      });

      // Resolver-relevant row writes already rotate targeted repair generations atomically. Keep
      // one bounded final safety pass over the compact materialized touch model so a completed
      // hierarchy sync leaves every retained Meta touch aligned with the final account snapshot.
      await enqueueMetaHierarchyPixelRepairs(connection.storeId, tx);
      return connection;
    });
  }

  async configureAssets(input: {
    connectionId: string;
    storeId: string;
    metaBusinessId: string | null;
    adAccounts: MetaAdAccountAsset[];
  }) {
    return prisma.$transaction(async (tx) => {
      const connection = await tx.metaConnection.update({
        where: { id: input.connectionId },
        data: {
          metaBusinessId: input.metaBusinessId,
          selectedAdAccountIds: input.adAccounts.map((account) => account.id),
        },
      });

      for (const account of input.adAccounts) {
        const data = {
          metaConnectionId: input.connectionId,
          name: account.name,
          status: account.accountStatus === null ? null : String(account.accountStatus),
          currency: account.currency,
          timezoneName: account.timezoneName,
          timezoneId: account.timezoneId,
          timezoneOffsetHours: account.timezoneOffsetHoursUtc,
          amountSpentMinor: account.amountSpentMinor,
          balanceMinor: account.balanceMinor,
          spendCapMinor: account.spendCapMinor,
          rawJson: account.raw as Prisma.InputJsonValue,
        };
        const nativeAccount = await tx.metaAdAccount.upsert({
          where: {
            storeId_metaAccountId: {
              storeId: input.storeId,
              metaAccountId: account.id,
            },
          },
          create: {
            storeId: input.storeId,
            metaAccountId: account.id,
            ...data,
          },
          update: data,
        });

        await advertisingWriteRepository.upsertAccount(tx, {
          id: nativeAccount.id,
          storeId: input.storeId,
          provider: 'META',
          providerEntityId: account.id,
          name: account.name,
          status: data.status,
          currency: account.currency,
          timezone: account.timezoneName,
          providerData: {
            timezoneId: account.timezoneId,
            timezoneOffsetHours: account.timezoneOffsetHoursUtc,
            amountSpentMinor: account.amountSpentMinor,
            balanceMinor: account.balanceMinor,
            spendCapMinor: account.spendCapMinor,
          },
          rawJson: account.raw,
          lastSyncedAt: nativeAccount.lastSyncedAt,
          createdAt: nativeAccount.createdAt,
          updatedAt: nativeAccount.updatedAt,
        });
      }

      // Selected account scope is part of provider truth. A deselected account stops syncing, so
      // retained Pixel touches must re-resolve immediately rather than continuing to treat stale
      // rows from that account as current exact provider identity.
      await enqueueMetaHierarchyPixelRepairs(input.storeId, tx);
      return connection;
    });
  }

  getStatus(storeId: string) {
    return prisma.metaConnection.findUnique({ where: { storeId }, select: connectionSelect });
  }
}
