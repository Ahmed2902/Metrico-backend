import type { Prisma } from '../../generated/prisma/client.js';
import { adConnectionKey, FULL_AD_READ } from '../ad-connections/index.js';
import {
  selectedAccountIdsOf,
  selectedAccountsSelect,
  selectedCatalogIdsOf,
  selectedCatalogsSelect,
  setSelectedAccounts,
  setSelectedCatalogs,
} from '../ad-connections/index.js';
import { prisma } from '../../lib/prisma.js';
import { advertisingWriteRepository } from '../advertising-store/index.js';

/**
 * TikTok's view of the shared `AdConnection` row. Storage is provider-neutral; the TikTok service
 * keeps its own vocabulary (`openId`, `businessCenterId`, `selectedAdvertiserIds`).
 */
function toTikTokConnection<
  R extends {
    externalUserId: string | null;
    externalBusinessId: string | null;
    tiktokAdvertisers: Array<{ advertiserId: string }>;
    tiktokCatalogs: Array<{ tiktokCatalogId: string }>;
  },
>(row: R) {
  const { externalUserId, externalBusinessId, tiktokAdvertisers, tiktokCatalogs, ...rest } = row;
  return {
    ...rest,
    openId: externalUserId,
    businessCenterId: externalBusinessId,
    selectedAdvertiserIds: selectedAccountIdsOf({ tiktokAdvertisers }),
    selectedCatalogIds: selectedCatalogIdsOf({ tiktokCatalogs }),
  };
}

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

export class TikTokRepository {
  findMembership(userId: string, storeId: string) {
    return prisma.storeMembership.findUnique({
      where: { userId_storeId: { userId, storeId }, disabledAt: null },
      select: { role: true },
    });
  }

  upsertConnection(input: {
    storeId: string;
    accessTokenCiphertext: string;
    scopes: string[];
    apiVersion: string;
  }) {
    return prisma.adConnection.upsert({
      where: adConnectionKey(input.storeId, 'TIKTOK'),
      create: {
        storeId: input.storeId,
        provider: 'TIKTOK',
        status: 'ACTIVE',
        accessTokenCiphertext: input.accessTokenCiphertext,
        scopes: input.scopes,
        apiVersion: input.apiVersion,
      },
      update: {
        status: 'ACTIVE',
        accessTokenCiphertext: input.accessTokenCiphertext,
        accessTokenExpiresAt: null,
        refreshTokenCiphertext: null,
        refreshTokenExpiresAt: null,
        scopes: input.scopes,
        apiVersion: input.apiVersion,
      },
      select: { id: true, storeId: true, status: true, scopes: true },
    });
  }

  async findConnectionForStore(storeId: string) {
    const row = await prisma.adConnection.findUnique({
      where: adConnectionKey(storeId, 'TIKTOK'),
      select: {
        id: true,
        storeId: true,
        status: true,
        externalUserId: true,
        externalBusinessId: true,
        ...selectedAccountsSelect.TIKTOK,
        ...selectedCatalogsSelect.TIKTOK,
        accessTokenCiphertext: true,
        accessTokenExpiresAt: true,
        refreshTokenCiphertext: true,
        refreshTokenExpiresAt: true,
        scopes: true,
        apiVersion: true,
        lastSyncedAt: true,
      },
    });
    return row ? toTikTokConnection(row) : null;
  }

  markConnectionReauthRequired(id: string) {
    return prisma.adConnection.updateMany({ where: { provider: 'TIKTOK', id, status: 'ACTIVE' }, data: { status: 'REAUTH_REQUIRED' } });
  }

  configureAssets(connectionId: string, businessCenterId: string | null, advertiserIds: string[]) {
    return prisma.$transaction(async (tx) => {
      const connection = await tx.adConnection.update({
        where: { id: connectionId },
        data: { externalBusinessId: businessCenterId },
      });
      // Advertisers were upserted before this call, so the selection lands on existing rows.
      await setSelectedAccounts(tx, 'TIKTOK', connectionId, advertiserIds);
      return connection;
    });
  }

  configureCatalogs(connectionId: string, catalogIds: string[]) {
    return setSelectedCatalogs(prisma, 'TIKTOK', connectionId, catalogIds);
  }

  /** Whether the full history of daily results was read once for this connection. */
  async hasFullInsightsRead(connectionId: string): Promise<boolean> {
    return (await prisma.syncRun.findFirst({ where: { adConnectionId: connectionId, provider: 'TIKTOK', resourceType: 'AdInsightsDaily', status: 'SUCCEEDED', mode: FULL_AD_READ }, select: { id: true } })) !== null;
  }

  markConnectionSynced(connectionId: string) {
    return prisma.adConnection.update({
      where: { id: connectionId },
      data: { lastSyncedAt: new Date() },
    });
  }

  upsertAdvertiser(input: {
    storeId: string;
    connectionId: string;
    advertiserId: string;
    name: string;
    status?: string | null;
    currency?: string | null;
    timezone?: string | null;
    countryCode?: string | null;
    industry?: string | null;
    company?: string | null;
    balance?: string | number | null;
    raw: unknown;
  }) {
    const data = {
      adConnectionId: input.connectionId,
      name: input.name,
      status: input.status,
      currency: input.currency,
      timezone: input.timezone,
      countryCode: input.countryCode,
      industry: input.industry,
      company: input.company,
      balance: input.balance,
      lastSyncedAt: new Date(),
      rawJson: json(input.raw),
    };
    return prisma.$transaction(async (tx) => {
      const nativeAccount = await tx.tikTokAdvertiser.upsert({
        where: { storeId_advertiserId: { storeId: input.storeId, advertiserId: input.advertiserId } },
        create: { storeId: input.storeId, advertiserId: input.advertiserId, ...data },
        update: data,
      });

      await advertisingWriteRepository.upsertAccount(tx, {
        id: nativeAccount.id,
        storeId: input.storeId,
        provider: 'TIKTOK',
        providerEntityId: input.advertiserId,
        name: input.name,
        status: input.status,
        currency: input.currency,
        timezone: input.timezone,
        providerData: {
          countryCode: input.countryCode,
          industry: input.industry,
          company: input.company,
          balance: input.balance,
        },
        rawJson: input.raw,
        lastSyncedAt: nativeAccount.lastSyncedAt,
        createdAt: nativeAccount.createdAt,
        updatedAt: nativeAccount.updatedAt,
      });
      return nativeAccount;
    });
  }
}
