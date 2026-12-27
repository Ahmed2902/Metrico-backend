import type { Prisma } from '../../generated/prisma/client.js';
import { adConnectionKey, FULL_AD_READ } from '../ad-connections/index.js';
import { prisma } from '../../lib/prisma.js';
import { advertisingWriteRepository } from '../advertising-store/index.js';
import {
  clearSelection,
  selectedAccountIdsOf,
  selectedAccountsSelect,
  setSelectedAccounts,
} from '../ad-connections/index.js';

/** Google Ads' view of the shared `AdConnection` row: the selected accounts are customer ids. */
function toGoogleAdsConnection<R extends { googleCustomers: Array<{ customerId: string }> }>(row: R) {
  const { googleCustomers, ...rest } = row;
  return { ...rest, selectedCustomerIds: selectedAccountIdsOf({ googleCustomers }) };
}

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

export type GoogleAdsTransaction = Prisma.TransactionClient;

export class GoogleAdsRepository {
  /** Run a unit of work in one database transaction (used by the hierarchy and metric syncs). */
  inTransaction<T>(work: (tx: GoogleAdsTransaction) => Promise<T>, options?: { timeout?: number }) {
    return prisma.$transaction(work, options);
  }

  /** Soft-delete hierarchy rows for this account that the latest sync no longer reported. */
  async softDeleteUnseenHierarchy(
    tx: GoogleAdsTransaction,
    accountId: string,
    seen: { campaignIds: string[]; groupIds: string[]; adIds: string[]; creativeIds: string[] },
  ) {
    const deletedAt = new Date();
    const where = (ids: string[]) => ({ accountId, id: { notIn: ids }, deletedAt: null });
    await tx.advertisingCampaign.updateMany({ where: where(seen.campaignIds), data: { deletedAt } });
    await tx.advertisingGroup.updateMany({ where: where(seen.groupIds), data: { deletedAt } });
    await tx.advertisingAd.updateMany({ where: where(seen.adIds), data: { deletedAt } });
    await tx.advertisingCreative.updateMany({ where: where(seen.creativeIds), data: { deletedAt } });
  }

  findMembership(userId: string, storeId: string) {
    return prisma.storeMembership.findUnique({ where: { userId_storeId: { userId, storeId }, disabledAt: null }, select: { role: true } });
  }

  upsertConnection(input: {
    storeId: string;
    accessTokenCiphertext: string;
    accessTokenExpiresAt: Date;
    refreshTokenCiphertext: string;
    scopes: string[];
    apiVersion: string;
  }) {
    return prisma.$transaction(async (tx) => {
      const connection = await tx.adConnection.upsert({
        where: adConnectionKey(input.storeId, 'GOOGLE_ADS'),
        create: { ...input, provider: 'GOOGLE_ADS', status: 'ACTIVE' },
        update: {
          status: 'ACTIVE',
          accessTokenCiphertext: input.accessTokenCiphertext,
          accessTokenExpiresAt: input.accessTokenExpiresAt,
          refreshTokenCiphertext: input.refreshTokenCiphertext,
          scopes: input.scopes,
          apiVersion: input.apiVersion,
          lastSyncStatus: null,
          lastSyncError: null,
        },
        select: { id: true, storeId: true, status: true, scopes: true, apiVersion: true },
      });

      // A successful OAuth exchange is a fresh authorization boundary. Provider-native discovery
      // and resume state from the previous credentials cannot authorize the new identity.
      await tx.googleAdsSyncCheckpoint.deleteMany({
        where: { adConnectionId: connection.id },
      });
      await tx.googleAdsCustomer.deleteMany({
        where: { storeId: input.storeId },
      });

      // Canonical Advertising* facts intentionally remain untouched. They are historical evidence,
      // but they are no longer merchant-selected until the current credentials rediscover/reselect.
      return connection;
    });
  }

  async findConnectionForStore(storeId: string) {
    const row = await prisma.adConnection.findUnique({
      where: adConnectionKey(storeId, 'GOOGLE_ADS'),
      include: selectedAccountsSelect.GOOGLE_ADS,
    });
    return row ? toGoogleAdsConnection(row) : null;
  }

  updateAccessToken(id: string, accessTokenCiphertext: string, accessTokenExpiresAt: Date) {
    return prisma.adConnection.update({ where: { id }, data: { accessTokenCiphertext, accessTokenExpiresAt, status: 'ACTIVE' } });
  }

  markReauthRequired(id: string) {
    return prisma.adConnection.update({ where: { id }, data: { status: 'REAUTH_REQUIRED' } });
  }

  disconnect(storeId: string) {
    return prisma.$transaction(async (tx) => {
      const connection = await tx.adConnection.update({
        where: adConnectionKey(storeId, 'GOOGLE_ADS'),
        data: { status: 'DISCONNECTED', accessTokenCiphertext: '', refreshTokenCiphertext: '', accessTokenExpiresAt: null },
      });
      await clearSelection(tx, 'GOOGLE_ADS', connection.id);
      return connection;
    });
  }

  configureCustomers(connectionId: string, selectedCustomerIds: string[]) {
    return setSelectedAccounts(prisma, 'GOOGLE_ADS', connectionId, selectedCustomerIds);
  }

  async upsertDiscoveredCustomer(input: {
    storeId: string;
    connectionId: string;
    customerId: string;
    loginCustomerId: string | null;
    descriptiveName: string;
    status: string | null;
    currencyCode: string | null;
    timeZone: string | null;
    manager: boolean;
    testAccount: boolean;
    level: number | null;
    parentCustomerId: string | null;
    raw: unknown;
  }) {
    const loginCustomerId = input.loginCustomerId ?? input.parentCustomerId;
    return prisma.$transaction(async (tx) => {
      const existingStaging = await tx.googleAdsCustomer.findUnique({
        where: { storeId_customerId: { storeId: input.storeId, customerId: input.customerId } },
        select: { id: true },
      });
      const historicalAccount = existingStaging
        ? null
        : await tx.advertisingAccount.findUnique({
            where: {
              storeId_provider_providerEntityId: {
                storeId: input.storeId,
                provider: 'GOOGLE_ADS',
                providerEntityId: input.customerId,
              },
            },
            select: { id: true },
          });
      const customer = await tx.googleAdsCustomer.upsert({
        where: { storeId_customerId: { storeId: input.storeId, customerId: input.customerId } },
        create: {
          ...(historicalAccount ? { id: historicalAccount.id } : {}),
          storeId: input.storeId, adConnectionId: input.connectionId, customerId: input.customerId,
          loginCustomerId, descriptiveName: input.descriptiveName, status: input.status,
          currencyCode: input.currencyCode, timeZone: input.timeZone, manager: input.manager,
          testAccount: input.testAccount, level: input.level, parentCustomerId: input.parentCustomerId,
          rawJson: json(input.raw), lastDiscoveredAt: new Date(),
        },
        update: {
          adConnectionId: input.connectionId, loginCustomerId,
          descriptiveName: input.descriptiveName, status: input.status, currencyCode: input.currencyCode,
          timeZone: input.timeZone, manager: input.manager, testAccount: input.testAccount,
          level: input.level, parentCustomerId: input.parentCustomerId, rawJson: json(input.raw), lastDiscoveredAt: new Date(),
        },
      });
      await advertisingWriteRepository.upsertAccount(tx, {
        id: customer.id, storeId: input.storeId, provider: 'GOOGLE_ADS', providerEntityId: input.customerId,
        name: input.descriptiveName, status: input.status, currency: input.currencyCode, timezone: input.timeZone,
        providerData: { manager: input.manager, testAccount: input.testAccount, loginCustomerId, level: input.level, parentCustomerId: input.parentCustomerId },
        rawJson: input.raw, lastSyncedAt: null, createdAt: customer.createdAt, updatedAt: customer.updatedAt,
      });
      return customer;
    });
  }

  pruneDiscoveredCustomers(storeId: string, connectionId: string, currentCustomerIds: string[]) {
    return prisma.googleAdsCustomer.deleteMany({
      where: {
        storeId,
        adConnectionId: connectionId,
        ...(currentCustomerIds.length > 0
          ? { customerId: { notIn: currentCustomerIds } }
          : {}),
      },
    });
  }

  listCustomers(storeId: string) {
    return prisma.googleAdsCustomer.findMany({ where: { storeId }, orderBy: [{ manager: 'desc' }, { descriptiveName: 'asc' }, { customerId: 'asc' }] });
  }

  findSelectedCustomers(storeId: string, customerIds: string[]) {
    if (customerIds.length === 0) return Promise.resolve([]);
    return prisma.googleAdsCustomer.findMany({ where: { storeId, customerId: { in: customerIds } } });
  }

  /** Whether the full history was read once for this connection, for every customer selected then. */
  async hasFullRead(connectionId: string): Promise<boolean> {
    return (await prisma.syncRun.findFirst({ where: { adConnectionId: connectionId, provider: 'GOOGLE_ADS', resourceType: 'AdSync', status: 'SUCCEEDED', mode: FULL_AD_READ }, select: { id: true } })) !== null;
  }

  hasMetrics(accountId: string): Promise<boolean> {
    return prisma.advertisingDailyMetric.findFirst({ where: { accountId }, select: { id: true } }).then(Boolean);
  }

  listSyncCheckpoints(connectionId: string, customerId: string, kindPrefix = 'METRICS_') {
    return prisma.googleAdsSyncCheckpoint.findMany({
      where: {
        adConnectionId: connectionId,
        customerId,
        kind: { startsWith: kindPrefix },
      },
      select: { kind: true, windowStart: true, windowEnd: true },
    });
  }

  markSyncCheckpoint(input: {
    connectionId: string;
    customerId: string;
    kind: string;
    windowStart: Date;
    windowEnd: Date;
  }) {
    return prisma.googleAdsSyncCheckpoint.upsert({
      where: {
        adConnectionId_customerId_kind_windowStart_windowEnd: {
          adConnectionId: input.connectionId,
          customerId: input.customerId,
          kind: input.kind,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
        },
      },
      create: {
        adConnectionId: input.connectionId,
        customerId: input.customerId,
        kind: input.kind,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
      },
      update: { completedAt: new Date() },
    });
  }

  clearSyncCheckpoints(connectionId: string, kindPrefix = 'METRICS_') {
    return prisma.googleAdsSyncCheckpoint.deleteMany({
      where: { adConnectionId: connectionId, kind: { startsWith: kindPrefix } },
    });
  }

  markSyncResult(connectionId: string, input: { status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED'; error?: string | null }) {
    return prisma.adConnection.update({
      where: { id: connectionId },
      data: {
        ...(input.status === 'SUCCEEDED' ? { lastSyncedAt: new Date() } : {}),
        lastSyncStatus: input.status,
        lastSyncError: input.error ?? null,
      },
    });
  }
}
