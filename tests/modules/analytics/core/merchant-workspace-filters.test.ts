import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  product: { count: vi.fn(), findMany: vi.fn() },
  ad: { count: vi.fn(), findMany: vi.fn() },
  store: { findUnique: vi.fn() },
  daily: { groupBy: vi.fn() },
  resolve: vi.fn(),
}));
vi.mock('../../../../src/lib/prisma.js', () => ({
  prisma: {
    product: mocks.product,
    advertisingAd: mocks.ad,
    store: mocks.store,
    advertisingDailyMetric: mocks.daily,
  },
}));
vi.mock('../../../../src/modules/advertising/scope/advertising-scope.service.js', () => ({
  unifiedAdvertisingScopeService: { resolve: mocks.resolve },
}));
import { AnalyticsRepository } from '../../../../src/modules/analytics-core/read/meta-analytics.repository.js';
import { UnifiedPaidEntityRepository } from '../../../../src/modules/advertising/paid-entity/paid-entity.repository.js';
import { AdvertisingDailyReadService } from '../../../../src/modules/analytics/advertising-analytics/advertising-daily.read.service.js';
import { analyticsListQuerySchema } from '../../../../src/modules/analytics-core/schema/analytics.schema.js';
import {
  unifiedAdvertisingDailyQuerySchema,
  unifiedAdvertisingListQuerySchema,
} from '../../../../src/modules/advertising/read/advertising.schema.js';
const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const collectionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const adId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const accountId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.product.count.mockResolvedValue(0);
  mocks.product.findMany.mockResolvedValue([]);
  mocks.ad.count.mockResolvedValue(0);
  mocks.ad.findMany.mockResolvedValue([]);
  mocks.store.findUnique.mockResolvedValue({ ianaTimezone: 'UTC', currencyCode: 'USD' });
  mocks.resolve.mockResolvedValue({
    accounts: [
      {
        id: accountId,
        provider: 'TIKTOK',
        providerEntityId: 'native-account',
        name: 'Store account',
        currency: 'USD',
      },
    ],
  });
  mocks.daily.groupBy.mockResolvedValue([]);
});
describe('merchant workspace scoped reads', () => {
  it('applies identical collection/search/status filters to catalog rows and pagination counts', async () => {
    await new AnalyticsRepository().getProductsPage(storeId, 2, 25, {
      collectionId,
      search: 'hoodie',
      status: 'ACTIVE',
    });
    const where = mocks.product.count.mock.calls[0]![0].where;
    expect(where).toMatchObject({
      storeId,
      deletedAt: null,
      status: 'ACTIVE',
      collections: { some: { collectionId, collection: { storeId, deletedAt: null } } },
    });
    expect(where.OR).toContainEqual({ title: { contains: 'hoodie', mode: 'insensitive' } });
    expect(mocks.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where, skip: 25, take: 25 }),
    );
  });
  it('bounds filter input and rejects malformed entity identities', () => {
    expect(analyticsListQuerySchema.safeParse({ collectionId: 'foreign-text' }).success).toBe(
      false,
    );
    expect(analyticsListQuerySchema.safeParse({ search: 'x'.repeat(151) }).success).toBe(false);
    expect(unifiedAdvertisingListQuerySchema.safeParse({ entityId: 'not-a-uuid' }).success).toBe(
      false,
    );
    expect(unifiedAdvertisingDailyQuerySchema.safeParse({ adId: 'not-a-uuid' }).success).toBe(
      false,
    );
  });
  it('filters an ad record inside the selected store accounts rather than fetching a random first row', async () => {
    await new UnifiedPaidEntityRepository().page({
      storeId,
      accounts: [
        {
          id: accountId,
          provider: 'TIKTOK',
          providerEntityId: 'native-account',
          name: 'Account',
          currency: 'USD',
        },
      ] as never,
      kind: 'AD',
      page: 1,
      limit: 1,
      entityId: adId,
    });
    expect(mocks.ad.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: adId,
          accountId: { in: [accountId] },
          deletedAt: null,
        }),
        take: 1,
      }),
    );
  });
  it('filters daily ad performance using both the canonical ad ID and authorized account scope', async () => {
    await new AdvertisingDailyReadService().read(storeId, {
      provider: 'TIKTOK',
      days: 30,
      from: '2026-10-01',
      to: '2026-10-24',
      adId,
      breakdown: 'none',
    });
    expect(mocks.daily.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ accountId: { in: [accountId] }, adId, level: 'AD' }),
      }),
    );
  });
  it('filters daily performance by creative and can split the series per channel', async () => {
    const creativeId = '33333333-3333-4333-8333-333333333333';
    mocks.daily.groupBy.mockResolvedValueOnce([
      {
        date: new Date('2026-10-02T00:00:00.000Z'),
        currency: 'USD',
        _sum: { spend: 10, conversionValue: 30, conversions: 2, impressions: 100, clicks: 5 },
        _count: { _all: 1, conversionValue: 1, conversions: 1 },
      },
    ]);
    const result = await new AdvertisingDailyReadService().read(storeId, {
      provider: 'TIKTOK',
      days: 30,
      from: '2026-10-01',
      to: '2026-10-24',
      creativeId,
      breakdown: 'provider',
    });
    expect(mocks.daily.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ creativeIdSnapshot: creativeId, level: 'AD' }),
      }),
    );
    expect(result.points[0]).toMatchObject({ provider: 'TIKTOK', spend: 10, purchaseValue: 30 });
    expect(result.converted).toBeNull();
    expect(unifiedAdvertisingDailyQuerySchema.parse({}).breakdown).toBe('none');
  });
  it('adds the days in the store currency when an account bills in another one', async () => {
    const day = (currency: string | null, spend: number, value: number | null) => ({
      date: new Date('2026-10-02T00:00:00.000Z'),
      currency,
      _sum: { spend, conversionValue: value, conversions: 1, impressions: 100, clicks: 5 },
      _count: { _all: 1, conversionValue: value === null ? 0 : 1, conversions: 1 },
    });
    const query = { provider: 'TIKTOK' as const, days: 30, from: '2026-10-01', to: '2026-10-24', breakdown: 'none' as const };
    const halfRate = async <T extends { currency: string | null; spend: number; conversionValue?: number | null }>(rows: readonly T[], to: string) =>
      rows.map((row) => (row.currency === 'EGP' ? { ...row, currency: to, spend: row.spend / 2, conversionValue: row.conversionValue == null ? null : row.conversionValue / 2 } : row));
    const service = new AdvertisingDailyReadService(undefined, halfRate as never);

    mocks.daily.groupBy.mockResolvedValueOnce([day('USD', 10, 30), day('EGP', 40, 100), day('KWD', 7, 9)]);
    const result = await service.read(storeId, query);
    expect(result.points.map((p) => [p.currency, p.spend])).toEqual([['EGP', 40], ['KWD', 7], ['USD', 10]]);
    // A currency without a rate is named, never added as it is.
    expect(result.converted).toEqual({ currency: 'USD', leftOut: ['KWD'], points: [{ date: '2026-10-02', currency: 'USD', spend: 30, purchaseValue: 80, purchases: 2, impressions: 200, clicks: 10 }] });

    // A value that is not known stays not known after the conversion.
    mocks.daily.groupBy.mockResolvedValueOnce([day('USD', 10, 30), day('EGP', 40, null)]);
    expect((await service.read(storeId, query)).converted?.points[0]).toMatchObject({ spend: 30, purchaseValue: null });
  });
});
