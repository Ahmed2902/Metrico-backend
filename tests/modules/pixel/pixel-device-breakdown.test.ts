import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryRaw = vi.fn();
const findUnique = vi.fn();
vi.mock('../../../src/lib/prisma.js', () => ({ prisma: { $queryRaw: queryRaw, store: { findUnique } } }));

const { readDeviceBreakdown } = await import('../../../src/modules/pixel/behavior/pixel-device-breakdown.read.js');

describe('device breakdown', () => {
  beforeEach(() => {
    queryRaw.mockReset();
    findUnique.mockReset().mockResolvedValue({ ianaTimezone: 'Africa/Cairo' });
  });

  it('reports each class, and sessions from before capture as notCaptured rather than a device or zero', async () => {
    queryRaw.mockResolvedValue([
      { device: 'MOBILE', sessions: 8n, purchases: 2n },
      { device: 'DESKTOP', sessions: 2, purchases: 1 },
      { device: null, sessions: 5n, purchases: 1n },
    ]);
    const result = await readDeviceBreakdown('s', { from: '2026-12-01', to: '2026-12-07' } as never, new Date('2026-12-10T00:00:00Z'));
    expect(result.devices).toEqual([
      { deviceClass: 'MOBILE', sessions: 8, linkedPurchaseSessions: 2 },
      { deviceClass: 'TABLET', sessions: 0, linkedPurchaseSessions: 0 },
      { deviceClass: 'DESKTOP', sessions: 2, linkedPurchaseSessions: 1 },
      { deviceClass: 'UNKNOWN', sessions: 0, linkedPurchaseSessions: 0 },
    ]);
    expect(result.notCaptured).toEqual({ sessions: 5, linkedPurchaseSessions: 1 });
    expect(result.totalSessions).toBe(15);
  });

  it('answers 404 for an unknown store', async () => {
    findUnique.mockResolvedValue(null);
    await expect(readDeviceBreakdown('x', {} as never)).rejects.toMatchObject({ statusCode: 404 });
  });
});
