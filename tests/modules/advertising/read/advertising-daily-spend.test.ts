import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../../src/lib/prisma.js';
import { UnifiedAdvertisingRepository } from '../../../../src/modules/advertising/read/advertising.repository.js';
import { UnifiedAdvertisingService } from '../../../../src/modules/advertising/read/advertising.service.js';

const [old, recent] = [new Date('2026-03-01T03:00:00Z'), new Date('2026-03-06T03:00:00Z')];

describe('when the ad spend was last read', () => {
  const read = async (channels: Array<[string, Date | null]>) => {
    const spendReadAt = vi.fn().mockResolvedValue(channels.map(([, at]) => at));
    const service = new UnifiedAdvertisingService(
      { dailySpend: async () => [], spendReadAt, spendReadFrom: async () => channels.map(() => null) } as never,
      { getStoreContext: async () => ({ currencyCode: 'EGP' }) } as never,
      {} as never,
      // The connection's own date is always recent here: it must not be used.
      { resolve: async () => ({ accounts: channels.map(([provider]) => ({ id: provider, provider, currency: 'EGP' })), states: channels.map(([provider]) => ({ provider, lastSyncedAt: recent })) }) } as never,
    );
    const { syncedAt } = await service.dailySpend('s1', '2026-03-01', '2026-03-02');
    expect(spendReadAt).toHaveBeenCalledWith('s1', channels.map(([provider]) => provider));
    return syncedAt;
  };

  it('is the oldest of the channels in use, and unknown when one was never read', async () => {
    expect(await read([['META', recent], ['TIKTOK', old]])).toEqual(old);
    expect(await read([['META', recent]])).toEqual(recent);
    expect(await read([['META', recent], ['GOOGLE_ADS', null]])).toBeNull();
    expect(await read([])).toBeNull();
  });
});

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
describeDatabase('the last read of the spend itself, with a real database', () => {
  const storeIds: string[] = [];
  afterEach(async () => {
    for (const storeId of storeIds.splice(0)) {
      await prisma.advertisingDailyMetric.deleteMany({ where: { account: { storeId } } });
      await prisma.advertisingAccount.deleteMany({ where: { storeId } });
      await prisma.syncRun.deleteMany({ where: { adConnection: { is: { storeId } } } });
      await prisma.adConnection.deleteMany({ where: { storeId } });
      await prisma.store.delete({ where: { id: storeId } });
    }
  });
  const store = async () => {
    const unique = randomUUID();
    const { id } = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Ads', myshopifyDomain: `ads-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
    storeIds.push(id);
    return id;
  };
  const connect = (storeId: string, provider: 'META' | 'TIKTOK' | 'GOOGLE_ADS', lastSyncedAt: Date | null) => prisma.adConnection.create({ data: { storeId, provider, accessTokenCiphertext: 'TEST', apiVersion: 'test', lastSyncedAt } });
  const run = (adConnectionId: string, provider: 'META' | 'TIKTOK' | 'GOOGLE_ADS', resourceType: string, status: 'SUCCEEDED' | 'FAILED', at: Date, mode?: string) => prisma.syncRun.create({ data: { provider, adConnectionId, resourceType, status, mode: mode ?? null, apiVersion: 'test', startedAt: at, finishedAt: new Date(at.getTime() + 60_000), createdAt: at } });

  it('ignores a campaign list that was read and a spend read that failed', async () => {
    const [storeId, other] = [await store(), await store()];
    const repository = new UnifiedAdvertisingRepository();
    const meta = await connect(storeId, 'META', recent);
    const tiktok = await connect(storeId, 'TIKTOK', old);
    await connect(storeId, 'GOOGLE_ADS', recent);
    // Another store's run must not count.
    await run((await connect(other, 'META', recent)).id, 'META', 'AdInsightsDaily', 'SUCCEEDED', recent);
    expect(await repository.spendReadAt(storeId, ['META'])).toEqual([null]);

    await run(meta.id, 'META', 'AdInsightsDaily', 'SUCCEEDED', old);
    await run(meta.id, 'META', 'AdInsightsDaily', 'FAILED', recent);
    await run(meta.id, 'META', 'AdsHierarchy', 'SUCCEEDED', recent);
    // The other way round: the campaign list is old, the spend is not.
    await run(tiktok.id, 'TIKTOK', 'AdsHierarchy', 'SUCCEEDED', old);
    await run(tiktok.id, 'TIKTOK', 'AdInsightsDaily', 'SUCCEEDED', recent);
    expect(await repository.spendReadAt(storeId, ['META', 'TIKTOK', 'GOOGLE_ADS'])).toEqual([old, recent, recent]);
  });

  it('knows spend from the first day a run reached, or from the first spend on record when that is earlier', async () => {
    const [storeId, other] = [await store(), await store()];
    const repository = new UnifiedAdvertisingRepository();
    const [meta, tiktok, google] = [await connect(storeId, 'META', recent), await connect(storeId, 'TIKTOK', recent), await connect(storeId, 'GOOGLE_ADS', recent)];
    await run((await connect(other, 'META', recent)).id, 'META', 'AdInsightsDaily', 'SUCCEEDED', old);
    expect(await repository.spendReadFrom(storeId, ['META', 'TIKTOK', 'GOOGLE_ADS'])).toEqual([null, null, null]);
    // The first Meta run reads 365 days, the run day included. Without a full read TikTok and Google Ads reach 35 days. A failed run proves nothing.
    await run(meta.id, 'META', 'AdInsightsDaily', 'FAILED', old);
    await run(meta.id, 'META', 'AdInsightsDaily', 'SUCCEEDED', recent);
    await run(tiktok.id, 'TIKTOK', 'AdInsightsDaily', 'SUCCEEDED', recent, 'INCREMENTAL');
    await run(google.id, 'GOOGLE_ADS', 'AdSync', 'SUCCEEDED', recent, 'INCREMENTAL');
    expect(await repository.spendReadFrom(storeId, ['META', 'TIKTOK', 'GOOGLE_ADS'])).toEqual(['2025-03-07', '2026-01-31', '2026-01-31']);
    await run(google.id, 'GOOGLE_ADS', 'AdSync', 'SUCCEEDED', recent, 'HISTORICAL');
    const account = await prisma.advertisingAccount.create({ data: { storeId, provider: 'TIKTOK', providerEntityId: randomUUID(), name: 'Account', currency: 'EGP' } });
    await prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId: account.id, level: 'AD', date: new Date('2025-12-01T00:00:00Z'), currency: 'EGP', spend: 20 } });
    expect(await repository.spendReadFrom(storeId, ['META', 'TIKTOK', 'GOOGLE_ADS'])).toEqual(['2025-03-07', '2025-12-01', '2025-03-07']);
  });

  it('finds the accounts of a channel that have spend, for this store and channel only', async () => {
    const [storeId, other] = [await store(), await store()];
    const account = (id: string, provider: 'META' | 'GOOGLE_ADS') => prisma.advertisingAccount.create({ data: { storeId: id, provider, providerEntityId: randomUUID(), name: 'Account', currency: 'EGP' } });
    const spend = (accountId: string) => prisma.advertisingDailyMetric.create({ data: { metricKey: `m-${randomUUID()}`, accountId, level: 'ACCOUNT', date: new Date('2026-03-01T00:00:00Z'), currency: 'EGP', spend: 20 } });
    const google = await account(storeId, 'GOOGLE_ADS');
    await account(storeId, 'GOOGLE_ADS');
    for (const a of [google, await account(storeId, 'META'), await account(other, 'GOOGLE_ADS')]) await spend(a.id);
    expect((await new UnifiedAdvertisingRepository().accountsWithSpend(storeId, 'GOOGLE_ADS')).map((a) => a.id)).toEqual([google.id]);
  });
});
