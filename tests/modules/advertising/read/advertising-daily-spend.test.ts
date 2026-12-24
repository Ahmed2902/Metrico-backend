import { describe, expect, it } from 'vitest';

import { UnifiedAdvertisingService } from '../../../../src/modules/advertising/read/advertising.service.js';

const read = async (synced: Array<[string, Date | null]>) => {
  const service = new UnifiedAdvertisingService(
    { dailySpend: async () => [] } as never,
    { getStoreContext: async () => ({ currencyCode: 'EGP' }) } as never,
    {} as never,
    { resolve: async () => ({ accounts: synced.map(([provider]) => ({ id: provider, provider })), states: [...synced.map(([provider, lastSyncedAt]) => ({ provider, lastSyncedAt })), { provider: 'NOT_SELECTED', lastSyncedAt: null }] }) } as never,
  );
  return (await service.dailySpend('s1', '2026-03-01', '2026-03-02')).syncedAt;
};

describe('when the ad spend was last read', () => {
  const [old, recent] = [new Date('2026-03-01T03:00:00Z'), new Date('2026-03-02T03:00:00Z')];
  it('is the oldest sync of the channels in use, and unknown when one was never synced', async () => {
    expect(await read([['META', recent], ['TIKTOK', old]])).toEqual(old);
    expect(await read([['META', recent]])).toEqual(recent);
    expect(await read([['META', recent], ['GOOGLE_ADS', null]])).toBeNull();
    expect(await read([])).toBeNull();
  });
});
