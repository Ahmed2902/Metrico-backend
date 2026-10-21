import { afterEach, expect, it, vi } from 'vitest';
import { Prisma, type WindsorMetaDestinationRow } from '../../../src/generated/prisma/client.js';
import { prisma } from '../../../src/lib/prisma.js';
import {
  WindsorMetaReadService,
  windsorInsightQuery,
} from '../../../src/modules/automation/windsor.read.js';

afterEach(() => vi.restoreAllMocks());
const row = (overrides: Partial<WindsorMetaDestinationRow> = {}): WindsorMetaDestinationRow => ({
  accountId: '111',
  reportDate: new Date('2026-10-19'),
  adId: '44',
  accountName: 'A',
  currency: 'EGP',
  campaignId: '22',
  campaignName: 'Campaign',
  adsetId: '33',
  adsetName: 'Group',
  adName: 'Ad',
  urlTags: 'utm_source=meta',
  spend: new Prisma.Decimal('12.300000001'),
  impressions: new Prisma.Decimal(100),
  clicks: new Prisma.Decimal(4),
  purchases: null,
  purchaseValue: null,
  receivedAt: new Date('2026-10-20T03:00:00Z'),
  ...overrides,
});

function setup(rows = [row()]) {
  vi.spyOn(prisma.windsorMetaConnection, 'findUnique').mockResolvedValue({
    authorizedAt: new Date(),
    accountId: '111',
    store: { shopifyConnection: { status: 'ACTIVE' } },
  } as never);
  const aggregate = vi.spyOn(prisma.windsorMetaDestinationRow, 'groupBy').mockResolvedValue([
    {
      accountId: '111',
      currency: 'EGP',
      _max: { reportDate: new Date('2026-10-19'), receivedAt: rows[0]?.receivedAt ?? null },
    },
  ] as never);
  const read = vi.spyOn(prisma.windsorMetaDestinationRow, 'findMany').mockResolvedValue(rows);
  const fetch = vi.spyOn(globalThis, 'fetch');
  const write = vi.spyOn(prisma.windsorMetaDestinationRow, 'upsert');
  const legacy = vi.spyOn(prisma.windsorMetaFact, 'findMany');
  return { read, aggregate, fetch, write, legacy };
}

it('reads only destination rows for the store binding, without provider calls or report writes', async () => {
  const mocks = setup();
  const result = await new WindsorMetaReadService().insights(
    'store-a',
    windsorInsightQuery.parse({}),
  );
  expect(result.summary.spend).toBe('12.300000001');
  expect(result.summary.websitePurchases).toBeNull();
  expect(result.lastSyncAt?.toISOString()).toBe('2026-10-20T03:00:00.000Z');
  expect(result.deliveryMode).toBe('WINDSOR_DESTINATION');
  expect(result.items[0]).toMatchObject({ id: '22', name: 'Campaign' });
  expect(result.coverage).toMatchObject({ accountDays: 1, adObservations: 1 });
  expect(mocks.read).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ accountId: { in: ['111', 'act_111'] } }),
    }),
  );
  expect(mocks.aggregate).toHaveBeenCalledWith(
    expect.objectContaining({ where: { accountId: { in: ['111', 'act_111'] } } }),
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.write).not.toHaveBeenCalled();
  expect(mocks.legacy).not.toHaveBeenCalled();
});

it('sums additive ad/day metrics once, preserves zero purchases and never sums reach', async () => {
  setup([
    row({
      spend: new Prisma.Decimal('10'),
      purchases: new Prisma.Decimal(0),
      purchaseValue: new Prisma.Decimal(0),
    }),
    row({
      adId: '45',
      spend: new Prisma.Decimal('5'),
      purchases: new Prisma.Decimal(1),
      purchaseValue: new Prisma.Decimal(30),
    }),
  ]);
  const result = await new WindsorMetaReadService().insights(
    'store-a',
    windsorInsightQuery.parse({}),
  );
  expect(result.summary).toMatchObject({
    spend: '15',
    impressions: '200',
    clicks: '8',
    websitePurchases: '1',
    websitePurchaseValue: '30',
    websiteRoas: '2',
  });
  expect(result.series).toHaveLength(1);
  expect(result.series[0]?.reach).toBeNull();
});

it('cannot read a different merchant account, including accounts already present in the shared destination', async () => {
  const { read, aggregate } = setup();
  await expect(
    new WindsorMetaReadService().insights(
      'store-a',
      windsorInsightQuery.parse({ accountId: '222' }),
    ),
  ).rejects.toMatchObject({ code: 'WINDSOR_ACCOUNT_NOT_IMPORTED' });
  expect(read).not.toHaveBeenCalled();
  expect(aggregate).not.toHaveBeenCalled();
});

it.each(['uninstalled', 'disconnected'])('does not read destination rows when %s', async (mode) => {
  const { read, aggregate } = setup();
  vi.mocked(prisma.windsorMetaConnection.findUnique).mockResolvedValue({
    authorizedAt: mode === 'disconnected' ? null : new Date(),
    accountId: '111',
    store: { shopifyConnection: { status: mode === 'uninstalled' ? 'UNINSTALLED' : 'ACTIVE' } },
  } as never);
  const result = await new WindsorMetaReadService().insights(
    'store-a',
    windsorInsightQuery.parse({}),
  );
  expect(result.accountId).toBeNull();
  expect(result.accounts).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  expect(aggregate).not.toHaveBeenCalled();
});

it('returns an empty saved view without calling Windsor when a destination has not delivered rows', async () => {
  const { fetch } = setup([]);
  const result = await new WindsorMetaReadService().insights(
    'store-a',
    windsorInsightQuery.parse({}),
  );
  expect(result.summary.spend).toBeNull();
  expect(result.items).toEqual([]);
  expect(result.lastSyncAt).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it('reads a prefixed Windsor account ID and rejects canonical duplicates instead of double-counting', async () => {
  const mocks = setup([row({ accountId: 'act_111' })]);
  await expect(
    new WindsorMetaReadService().insights('store-a', windsorInsightQuery.parse({})),
  ).resolves.toMatchObject({ accountId: '111', summary: { spend: '12.300000001' } });
  mocks.read.mockResolvedValue([row(), row({ accountId: 'act_111' })]);
  await expect(
    new WindsorMetaReadService().insights('store-a', windsorInsightQuery.parse({})),
  ).rejects.toMatchObject({ code: 'WINDSOR_DESTINATION_DUPLICATE' });
});
