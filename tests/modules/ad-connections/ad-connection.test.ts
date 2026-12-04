import { describe, expect, it } from 'vitest';
import {
  AD_PROVIDERS,
  adConnectionKey,
  channelSummary,
  connectionFor,
  isConnectedStatus,
  withChannelSummaries,
} from '../../../src/modules/ad-connections/ad-connection.js';

const synced = new Date('2026-12-04T10:00:00Z');
const store = {
  id: 's1',
  adConnections: [
    { provider: 'TIKTOK' as const, status: 'REAUTH_REQUIRED' as const, lastSyncedAt: null },
    { provider: 'META' as const, status: 'ACTIVE' as const, lastSyncedAt: synced },
  ],
};

describe('ad connection registry', () => {
  it('lists every channel once, so a new provider is one enum value away', () => {
    expect([...AD_PROVIDERS]).toEqual(['META', 'TIKTOK', 'GOOGLE_ADS']);
  });

  it('keys a connection by store and provider', () => {
    expect(adConnectionKey('s1', 'META')).toEqual({
      storeId_provider: { storeId: 's1', provider: 'META' },
    });
  });

  it('treats active and reauthorization-needed channels as connected', () => {
    expect(isConnectedStatus('ACTIVE')).toBe(true);
    expect(isConnectedStatus('REAUTH_REQUIRED')).toBe(true);
    expect(isConnectedStatus('DISCONNECTED')).toBe(false);
    expect(isConnectedStatus(null)).toBe(false);
  });

  it('picks one channel out of a store regardless of row order', () => {
    expect(connectionFor(store, 'META')?.status).toBe('ACTIVE');
    expect(connectionFor(store, 'GOOGLE_ADS')).toBeNull();
    expect(connectionFor(null, 'META')).toBeNull();
    expect(connectionFor({ adConnections: undefined }, 'META')).toBeNull();
  });

  it('keeps the per-channel summary keys older clients read, alongside the generic list', () => {
    const summarized = withChannelSummaries(store);
    expect(summarized.adConnections).toHaveLength(2);
    expect(summarized.metaConnection).toEqual({ status: 'ACTIVE', lastSyncedAt: synced });
    expect(summarized.tiktokConnection).toEqual({ status: 'REAUTH_REQUIRED', lastSyncedAt: null });
    expect(summarized.googleAdsConnection).toBeNull();
    expect(channelSummary(store, 'GOOGLE_ADS')).toBeNull();
  });
});
