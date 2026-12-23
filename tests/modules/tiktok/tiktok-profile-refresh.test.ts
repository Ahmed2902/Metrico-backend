import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { TikTokService } from '../../../src/modules/tiktok/tiktok.service.js';

function setup(getAdvertiserInfo: ReturnType<typeof vi.fn>) {
  const repository = { upsertAdvertiser: vi.fn(), markConnectionSynced: vi.fn(), markConnectionReauthRequired: vi.fn() };
  const ads = { syncSelectedAdvertisers: vi.fn().mockResolvedValue({ recordsRead: 1, recordsWritten: 1 }) };
  const integration = { startSyncRun: vi.fn().mockResolvedValue({ id: 'run' }), recordExternalPayload: vi.fn(), completeSyncRun: vi.fn(), failSyncRun: vi.fn() };
  const auth = { getApiContext: vi.fn().mockResolvedValue({ connectionId: 'c1', selectedAdvertiserIds: ['111'], apiVersion: 'v1.3', accessToken: 't' }) };
  const service = new TikTokService(repository as never, auth as never, { getAdvertiserInfo } as never, ads as never, integration as never, {} as never, {} as never, { resolveMappings: vi.fn() } as never);
  return { service, repository, ads };
}

describe('TikTok hierarchy sync refreshes the ad account balance (AHM-298)', () => {
  it('stores the balance of the selected advertisers only', async () => {
    const { service, repository } = setup(vi.fn().mockResolvedValue([{ advertiser_id: '111', name: 'Mine', balance: 250.5 }, { advertiser_id: '999', balance: 9 }]));
    await service.syncAdsHierarchy('s1');
    expect(repository.upsertAdvertiser).toHaveBeenCalledTimes(1);
    expect(repository.upsertAdvertiser).toHaveBeenCalledWith(expect.objectContaining({ storeId: 's1', advertiserId: '111', balance: 250.5 }));
  });
  it('keeps syncing the ads when the profile read fails, but not when TikTok must be reconnected', async () => {
    const down = setup(vi.fn().mockRejectedValue(new Error('timeout')));
    await down.service.syncAdsHierarchy('s1');
    expect(down.ads.syncSelectedAdvertisers).toHaveBeenCalled();
    const lost = setup(vi.fn().mockRejectedValue(new AppError('Reconnect', 401, 'TIKTOK_REAUTH_REQUIRED')));
    await expect(lost.service.syncAdsHierarchy('s1')).rejects.toMatchObject({ code: 'TIKTOK_REAUTH_REQUIRED' });
    expect(lost.repository.markConnectionReauthRequired).toHaveBeenCalledWith('c1');
  });
});
