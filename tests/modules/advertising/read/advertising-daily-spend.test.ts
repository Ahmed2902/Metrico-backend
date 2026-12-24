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
      { dailySpend: async () => [], spendReadAt } as never,
      { getStoreContext: async () => ({ currencyCode: 'EGP' }) } as never,
      {} as never,
      // The connection's own date is always recent here: it must not be used.
      { resolve: async () => ({ accounts: channels.map(([provider]) => ({ id: provider, provider })), states: channels.map(([provider]) => ({ provider, lastSyncedAt: recent })) }) } as never,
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
  const run = (adConnectionId: string, provider: 'META' | 'TIKTOK', resourceType: string, status: 'SUCCEEDED' | 'FAILED', at: Date) => prisma.syncRun.create({ data: { provider, adConnectionId, resourceType, status, apiVersion: 'test', startedAt: at, finishedAt: new Date(at.getTime() + 60_000), createdAt: at } });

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
});
