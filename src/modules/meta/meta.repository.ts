import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { adConnectionKey } from '../ad-connections/ad-connection.js';
import {
  clearSelection,
  selectedCatalogIdsOf,
  selectedCatalogsSelect,
  setSelectedAccounts,
} from '../ad-connections/ad-selection.js';
import { advertisingWriteRepository } from '../advertising-store/write/advertising-write.repository.js';
import { enqueueMetaHierarchyPixelRepairs } from '../tracking-core/invalidation/pixel-source-invalidation.js';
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

/** Ad accounts of a connection, with the flag that says which the merchant selected. */
const accountsWithSelection = { select: { ...adAccountSelect, selected: true } } as const;

const connectionSelect = {
  id: true,
  storeId: true,
  status: true,
  externalUserId: true,
  externalBusinessId: true,
  accessTokenExpiresAt: true,
  scopes: true,
  apiVersion: true,
  lastSyncedAt: true,
  metaAdAccounts: accountsWithSelection,
  ...selectedCatalogsSelect.META,
} satisfies Prisma.AdConnectionSelect;

type MetaConnectionRow = Prisma.AdConnectionGetPayload<{ select: typeof connectionSelect }>;

/**
 * Meta's view of the shared `AdConnection` row. Storage is provider-neutral; the Meta service
 * keeps its own vocabulary (`metaUserId`, `selectedAdAccountIds`) and the API contract is unchanged.
 */
export function toMetaConnection<R extends Partial<MetaConnectionRow>>(row: R) {
  const { externalUserId, externalBusinessId, accessTokenExpiresAt, metaAdAccounts, metaCatalogs, ...rest } = row;
  const accounts = (metaAdAccounts ?? []) as MetaConnectionRow['metaAdAccounts'];
  return {
    ...rest,
    metaUserId: externalUserId as MetaConnectionRow['externalUserId'],
    metaBusinessId: externalBusinessId as MetaConnectionRow['externalBusinessId'],
    selectedAdAccountIds: accounts.filter((account) => account.selected).map((account) => account.metaAccountId),
    selectedCatalogIds: selectedCatalogIdsOf({ metaCatalogs }),
    tokenExpiresAt: accessTokenExpiresAt as MetaConnectionRow['accessTokenExpiresAt'],
    // The `selected` flag is storage detail; the API keeps returning the same account fields.
    adAccounts: accounts.map(({ selected: _selected, ...account }) => account),
  };
}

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
      externalUserId: input.metaUserId,
      accessTokenCiphertext: input.accessTokenCiphertext,
      accessTokenExpiresAt: input.tokenExpiresAt,
      scopes: input.scopes,
      apiVersion: input.apiVersion,
    };
    const query = {
      where: adConnectionKey(input.storeId, 'META'),
      create: { storeId: input.storeId, provider: 'META' as const, ...data },
      update: {
        ...data,
        ...(input.resetAssets
          ? {
              externalBusinessId: null,
              lastSyncedAt: null,
            }
          : {}),
      },
      select: {
        id: true,
        storeId: true,
        externalUserId: true,
        externalBusinessId: true,
        scopes: true,
        apiVersion: true,
        accessTokenExpiresAt: true,
        metaAdAccounts: accountsWithSelection,
        ...selectedCatalogsSelect.META,
      },
    } satisfies Prisma.AdConnectionUpsertArgs;
    if (!input.resetAssets) return prisma.adConnection.upsert(query).then(toMetaConnection);
    return prisma.$transaction(async (tx) => {
      const upserted = await tx.adConnection.upsert(query);
      // A replacement identity starts with nothing selected.
      await clearSelection(tx, 'META', upserted.id);
      const connection = toMetaConnection({
        ...upserted,
        metaAdAccounts: upserted.metaAdAccounts.map((account) => ({ ...account, selected: false })),
        metaCatalogs: [],
      });
      // A replacement identity must not keep sending to the previous identity's pixel.
      await tx.conversionDestination.updateMany({
        where: { storeId: input.storeId, provider: 'META' },
        data: { status: 'DISABLED', accessTokenCiphertext: null },
      });
      await enqueueMetaHierarchyPixelRepairs(input.storeId, tx);
      return connection;
    });
  }

  async findConnectionForStore(storeId: string) {
    const row = await prisma.adConnection.findUnique({
      where: adConnectionKey(storeId, 'META'),
      select: { ...connectionSelect, accessTokenCiphertext: true },
    });
    return row ? toMetaConnection(row) : null;
  }

  markConnectionReauthRequired(connectionId: string) {
    return prisma.adConnection.updateMany({
      where: { id: connectionId, provider: 'META', status: 'ACTIVE' },
      data: { status: 'REAUTH_REQUIRED' },
    });
  }

  async markConnectionSynced(connectionId: string, syncedAt = new Date()) {
    return prisma.$transaction(async (tx) => {
      const connection = await tx.adConnection.update({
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
      const connection = await tx.adConnection.update({
        where: { id: input.connectionId },
        data: { externalBusinessId: input.metaBusinessId },
      });

      for (const account of input.adAccounts) {
        const data = {
          adConnectionId: input.connectionId,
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

      // Rows exist now, so the selection can be recorded on them.
      await setSelectedAccounts(tx, 'META', input.connectionId, input.adAccounts.map((account) => account.id));

      // Selected account scope is part of provider truth. A deselected account stops syncing, so
      // retained Pixel touches must re-resolve immediately rather than continuing to treat stale
      // rows from that account as current exact provider identity.
      await enqueueMetaHierarchyPixelRepairs(input.storeId, tx);
      return connection;
    });
  }

  async getStatus(storeId: string) {
    const row = await prisma.adConnection.findUnique({
      where: adConnectionKey(storeId, 'META'),
      select: connectionSelect,
    });
    return row ? toMetaConnection(row) : null;
  }
}
