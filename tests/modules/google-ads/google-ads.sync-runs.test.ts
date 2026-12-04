import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../../src/errors/app-error.js';
import { GoogleAdsService } from '../../../src/modules/google-ads/google-ads.service.js';

function harness(searchImpl: () => Promise<unknown>) {
  const repository = {
    findSelectedCustomers: vi.fn(async () => [
      { customerId: '1234567890', loginCustomerId: null, id: 'c1', descriptiveName: 'C' },
    ]),
    markReauthRequired: vi.fn(),
    markSyncResult: vi.fn(),
    clearSyncCheckpoints: vi.fn(),
  };
  const auth = {
    getApiContext: vi.fn(async () => ({
      connectionId: 'connection-1',
      storeId: 'store-1',
      accessToken: 'token',
      apiVersion: 'v25',
      scopes: [],
      selectedCustomerIds: ['1234567890'],
    })),
  };
  const api = { search: vi.fn(searchImpl) };
  const syncRuns = {
    startSyncRun: vi.fn(async () => ({ id: 'run-1' })),
    completeSyncRun: vi.fn(async () => ({})),
    failSyncRun: vi.fn(async () => ({})),
  };
  const service = new GoogleAdsService(
    repository as never,
    auth as never,
    api as never,
    syncRuns as never,
  );
  return { service, repository, syncRuns };
}

describe('Google Ads sync history', () => {
  it('records a GOOGLE_ADS sync run against the shared connection and fails it on reauthorization', async () => {
    const { service, syncRuns, repository } = harness(async () => {
      throw new AppError('expired', 401, 'GOOGLE_ADS_REAUTH_REQUIRED');
    });
    await expect(service.sync('store-1', 'INCREMENTAL')).rejects.toMatchObject({
      code: 'GOOGLE_ADS_REAUTH_REQUIRED',
    });
    expect(syncRuns.startSyncRun).toHaveBeenCalledWith({
      provider: 'GOOGLE_ADS',
      connectionId: 'connection-1',
      resourceType: 'AdSync',
      mode: 'INCREMENTAL',
      apiVersion: 'v25',
    });
    expect(syncRuns.failSyncRun).toHaveBeenCalledWith('run-1', expect.any(AppError));
    expect(syncRuns.completeSyncRun).not.toHaveBeenCalled();
    expect(repository.markReauthRequired).toHaveBeenCalledWith('connection-1');
  });

  it('fails the run when every customer fails, and never fails the sync because history could not be written', async () => {
    const { service, syncRuns } = harness(async () => {
      throw new Error('boom');
    });
    syncRuns.startSyncRun.mockRejectedValueOnce(new Error('history unavailable'));
    // History is unavailable: the sync still runs and reports its own failure, not a history error.
    await expect(service.sync('store-1', 'INCREMENTAL')).rejects.toMatchObject({
      code: 'GOOGLE_ADS_SYNC_FAILED',
    });
    expect(syncRuns.failSyncRun).not.toHaveBeenCalled();

    // With history available, the same total failure fails the run instead of completing it.
    await expect(service.sync('store-1', 'INCREMENTAL')).rejects.toMatchObject({
      code: 'GOOGLE_ADS_SYNC_FAILED',
    });
    expect(syncRuns.failSyncRun).toHaveBeenCalledWith('run-1', expect.stringContaining('failed'));
    expect(syncRuns.completeSyncRun).not.toHaveBeenCalled();
  });
});
