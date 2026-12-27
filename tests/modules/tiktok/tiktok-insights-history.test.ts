import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { TikTokInsightsService } from '../../../src/modules/tiktok/insights/tiktok-insights.service.js';
import { TikTokService } from '../../../src/modules/tiktok/tiktok.service.js';

const row = (adId: string, spend: string) => ({ dimensions: { ad_id: adId, stat_time_day: '2026-03-01 00:00:00' }, metrics: { spend } });

function insights(rows: unknown[], hasInsights: boolean) {
  const repository = { hasInsights: vi.fn(async () => hasInsights), findLocalAds: vi.fn(async () => [{ id: 'ad-1', tiktokAdId: '1', advertiserDbId: 'adv', campaignId: 'c', adGroupId: 'g' }]), upsertInsights: vi.fn(async (batch: unknown[]) => batch) };
  const paginate = vi.fn().mockResolvedValueOnce(rows).mockResolvedValue([]);
  const service = new TikTokInsightsService(repository as never, { findSelectedAdvertisers: async () => [{ id: 'adv', advertiserId: '111', currency: 'EGP' }] } as never, { paginate } as never);
  const reach = () => Math.round((Date.now() - Date.parse((paginate.mock.calls[0]![2] as { start_date: string }).start_date)) / 86_400_000);
  return { service, repository, reach };
}
const context = { selectedAdvertiserIds: ['111'] } as never;

describe('TikTok daily results', () => {
  it('keeps the spend of an ad that TikTok no longer lists on the account, without an ad', async () => {
    const t = insights([row('1', '10'), row('deleted', '25')], true);
    expect(await t.service.syncSelectedAdvertisers('s1', context)).toEqual({ recordsRead: 2, recordsWritten: 2 });
    expect(t.repository.upsertInsights.mock.calls[0]![0]).toMatchObject([
      { advertiserDbId: 'adv', adId: 'ad-1', campaignId: 'c', adGroupId: 'g', spend: 10 },
      { advertiserDbId: 'adv', adId: null, campaignId: null, adGroupId: null, spend: 25, accountCurrency: 'EGP' },
    ]);
  });

  it('reads a year for an advertiser without results, and 35 days again after', async () => {
    const [first, daily] = [insights([], false), insights([], true)];
    await first.service.syncSelectedAdvertisers('s1', context);
    await daily.service.syncSelectedAdvertisers('s1', context);
    expect(first.reach()).toBeGreaterThan(360);
    expect(daily.reach()).toBeLessThan(37);
  });

  it('reads a year until one full read succeeded, and says so in the run', async () => {
    const sync = async (full: boolean, lookbackDays?: number, failure?: Error) => {
      const syncSelectedAdvertisers = vi.fn(async () => ({ recordsRead: 0, recordsWritten: 0 }));
      if (failure) syncSelectedAdvertisers.mockRejectedValueOnce(failure);
      const startSyncRun = vi.fn(async (_run: { mode: string }) => ({ id: 'run' }));
      const service = new TikTokService(
        { hasFullInsightsRead: async () => full, markConnectionSynced: vi.fn() } as never,
        { getApiContext: async () => ({ connectionId: 'c1', selectedAdvertiserIds: ['111'], apiVersion: 'v1.3', accessToken: 't' }) } as never,
        {} as never, {} as never, { startSyncRun, completeSyncRun: vi.fn(), failSyncRun: vi.fn() } as never, {} as never, { syncSelectedAdvertisers } as never, {} as never,
      );
      await service.syncInsights('s1', lookbackDays);
      return startSyncRun.mock.calls.flatMap(([run], i) => [run.mode, (syncSelectedAdvertisers.mock.calls as unknown as unknown[][])[i]![2]]);
    };
    expect(await sync(false)).toEqual(['HISTORICAL', 365]);
    expect(await sync(true)).toEqual(['INCREMENTAL', undefined]);
    expect(await sync(false, 7)).toEqual(['INCREMENTAL', 7]);
    // The year fails: the recent days are still read, once. A lost permission or a failed daily read still fails.
    expect(await sync(false, undefined, new Error('too old'))).toEqual(['HISTORICAL', 365, 'INCREMENTAL', 35]);
    await expect(sync(false, undefined, new AppError('Reconnect', 401, 'TIKTOK_REAUTH_REQUIRED'))).rejects.toThrow('Reconnect');
    await expect(sync(true, undefined, new Error('down'))).rejects.toThrow('down');
  });
});
