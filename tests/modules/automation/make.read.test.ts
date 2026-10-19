import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../../src/lib/prisma.js';
import {
  makeHierarchy,
  makeMetrics,
  makeInsightQuery,
  MakeMetaReadService,
} from '../../../src/modules/automation/make.read.js';
const date = new Date('2026-10-19');
const fact = (level = 'ad', extra: Record<string, unknown> = {}) => ({
  level,
  entityId: '33',
  reportDate: date,
  currency: 'EGP',
  metrics: {
    spend: '0.1',
    impressions: '100',
    clicks: '2',
    campaign_id: '11',
    campaign_name: 'Campaign',
    adset_id: '22',
    adset_name: 'Ad set',
    ad_id: '33',
    ad_name: 'Ad',
    ...extra,
  },
});
afterEach(() => vi.restoreAllMocks());
describe('Make-backed active Meta reporting', () => {
  it('rolls up additive ad facts without overlapping account totals or money rounding', () => {
    const facts = [
      fact('account', { spend: '100' }),
      fact(),
      fact('ad', { spend: '0.2', ad_id: '44' }),
    ];
    const campaigns = makeHierarchy(facts, 'campaign');
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0]).toMatchObject({
      id: '11',
      name: 'Campaign',
      metrics: { spend: '0.3', impressions: '200', clicks: '4', ctr: '2', cpc: '0.075' },
    });
    expect(makeHierarchy(facts, 'ad')).toHaveLength(2);
    expect(campaigns[0]).not.toHaveProperty('reach');
    expect(campaigns[0]!.metrics.websitePurchases).toBeNull();
  });
  it('does not invent purchase zeros, add overlapping action types, or average provider ratios', () => {
    const explicit = fact('ad', {
      spend: '10',
      actions: [
        { action_type: 'offsite_conversion.fb_pixel_purchase', value: '2' },
        { action_type: 'purchase', value: '9' },
      ],
      action_values: [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: '50' }],
    });
    expect(makeMetrics([explicit])).toMatchObject({
      websitePurchases: '2',
      websitePurchaseValue: '50',
      websiteRoas: '5',
    });
    expect(makeMetrics([explicit, fact()])).toMatchObject({
      websitePurchases: null,
      websitePurchaseValue: null,
      websiteRoas: null,
    });
    expect(makeMetrics([])).toMatchObject({
      spend: null,
      impressions: null,
      clicks: null,
      ctr: null,
    });
  });
  it('keeps different ad sets distinct within a campaign', () => {
    const items = makeHierarchy(
      [fact(), fact('ad', { adset_id: '77', adset_name: 'Second set' })],
      'adset',
    );
    expect(items.map((r) => r.id)).toEqual(['22', '77']);
  });
  it('reads only this store’s imported account/window without executing Make', async () => {
    vi.spyOn(prisma.makeMetaConnection, 'findUnique').mockResolvedValue({
      accountId: 'act_111',
      reportingEnabled: true,
      lastSyncAt: date,
      lastError: null,
    } as never);
    vi.spyOn(prisma.makeMetaFact, 'groupBy').mockResolvedValue([
      { accountId: '111', currency: 'EGP', _max: { reportDate: date } },
    ] as never);
    const read = vi
      .spyOn(prisma.makeMetaFact, 'findMany')
      .mockResolvedValue([fact('account'), fact()] as never);
    const report = await new MakeMetaReadService().insights(
      'merchant-a',
      makeInsightQuery.parse({}),
    );
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          storeId: 'merchant-a',
          accountId: '111',
          reportDate: { gte: new Date('2026-10-13'), lte: date },
        },
      }),
    );
    expect(report).toMatchObject({
      accountId: '111',
      coverage: { accountDays: 1, adObservations: 1 },
      summary: { spend: '0.1' },
    });
    expect(report.items).toHaveLength(1);
    expect(() => makeInsightQuery.parse({ storeId: 'merchant-b' })).toThrow();
    read.mockClear();
    await expect(
      new MakeMetaReadService().insights(
        'merchant-a',
        makeInsightQuery.parse({ accountId: '999' }),
      ),
    ).rejects.toMatchObject({ code: 'MAKE_ACCOUNT_NOT_IMPORTED' });
    expect(read).not.toHaveBeenCalled();
  });
  it('does not mix conflicting account currencies', async () => {
    vi.spyOn(prisma.makeMetaConnection, 'findUnique').mockResolvedValue({
      accountId: 'act_111',
    } as never);
    vi.spyOn(prisma.makeMetaFact, 'groupBy').mockResolvedValue([
      { accountId: '111', currency: 'EGP', _max: { reportDate: date } },
    ] as never);
    vi.spyOn(prisma.makeMetaFact, 'findMany').mockResolvedValue([
      fact(),
      { ...fact(), currency: 'USD' },
    ] as never);
    await expect(
      new MakeMetaReadService().insights('merchant-a', makeInsightQuery.parse({})),
    ).rejects.toMatchObject({ code: 'MAKE_CURRENCY_CONFLICT' });
  });
});
