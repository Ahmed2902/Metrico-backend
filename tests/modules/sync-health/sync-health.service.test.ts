import { describe, expect, it, vi } from 'vitest';

import type { SyncHealthRepository } from '../../../src/modules/sync-health/sync-health.repository.js';
import { SyncHealthService } from '../../../src/modules/sync-health/sync-health.service.js';

const MB = 1024 * 1024;
const now = new Date('2026-12-02T12:00:00Z');

function setup(
  connections: Record<string, { status: string; lastSyncedAt: Date | null } | null>,
  bytes: Array<{ provider: string; bytes: number }> = [],
) {
  const repository = {
    storeConnections: vi.fn().mockResolvedValue({
      shopifyConnection: connections.shopifyConnection ?? null,
      // Advertising channels share one table; the cases below name them by channel for readability.
      adConnections: (
        [
          ['META', 'metaConnection'],
          ['TIKTOK', 'tiktokConnection'],
          ['GOOGLE_ADS', 'googleAdsConnection'],
        ] as const
      ).flatMap(([provider, key]) => (connections[key] ? [{ provider, ...connections[key] }] : [])),
    }),
  } as unknown as SyncHealthRepository;
  const budget = {
    todayByProvider: vi.fn().mockResolvedValue({
      day: '2026-12-02',
      providers: bytes,
      supabase: { status: 'UNKNOWN' },
    }),
  };
  return new SyncHealthService(repository, budget as never, () => now);
}

describe('SyncHealthService', () => {
  it('lists only connected integrations and marks fresh ones healthy', async () => {
    const out = await setup({
      shopifyConnection: { status: 'ACTIVE', lastSyncedAt: new Date('2026-12-02T03:00:00Z') },
    }).read('s1');
    expect(out.integrations).toEqual([
      expect.objectContaining({ provider: 'SHOPIFY', freshness: 'FRESH', alerts: [] }),
    ]);
    expect(out.alertCount).toBe(0);
  });

  it('flags stale (over 26 hours) and never-synced and suppresses recommendations', async () => {
    const out = await setup({
      shopifyConnection: { status: 'ACTIVE', lastSyncedAt: new Date('2026-12-01T08:00:00Z') },
      metaConnection: { status: 'ACTIVE', lastSyncedAt: null },
    }).read('s1');
    const byProvider = Object.fromEntries(out.integrations.map((i) => [i.provider, i]));
    expect(byProvider.SHOPIFY).toMatchObject({ freshness: 'STALE', suppressRecommendations: true });
    expect(byProvider.META!.alerts).toContain('NEVER_SYNCED');
  });

  it('flags a paused integration and an inactive connection, and keeps Supabase Unknown', async () => {
    const out = await setup(
      {
        tiktokConnection: {
          status: 'REAUTH_REQUIRED',
          lastSyncedAt: new Date('2026-12-02T03:00:00Z'),
        },
      },
      [{ provider: 'TIKTOK', bytes: 25 * MB }],
    ).read('s1');
    expect(out.integrations[0]!.alerts).toEqual(['NOT_ACTIVE', 'BUDGET_PAUSED']);
    expect(out.supabase).toEqual({ status: 'UNKNOWN' });
  });
});
