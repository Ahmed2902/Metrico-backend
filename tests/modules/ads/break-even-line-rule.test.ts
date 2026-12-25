import { describe, expect, it, vi } from 'vitest';

import { AdsService } from '../../../src/modules/ads/ads.service.js';
import type { AttributedResultRow } from '../../../src/modules/ads/break-even.repository.js';
import { BreakEvenService } from '../../../src/modules/ads/break-even.service.js';
import type { ProductEconomics } from '../../../src/modules/business-performance/index.js';

const NOW = new Date('2026-03-20T12:00:00.000Z');
const stores = { storeSettings: async () => ({ id: 's', currencyCode: 'EGP', ianaTimezone: 'UTC' }) } as never;
const known = (amount: number) => ({ amount, knownAmount: amount, state: 'KNOWN', coverage: null, sources: [], notes: [] });
const money = {
  read: async () => ({
    total: { orders: 100, revenue: { netRevenue: known(1000), shippingCharged: known(0) }, costs: { shippingCost: known(100), paymentFees: known(0), returnLoss: known(0), otherCosts: known(0) } },
  }),
} as never;
const economics = (over: Partial<ProductEconomics> = {}): ProductEconomics => ({ productId: 'p', lines: 10, knownLines: 10, revenue: 1000, cogs: 400, weightRevenue: 1000, recalculatingLines: 0, unreadableLines: 0, ...over });
const credited = (over: Partial<AttributedResultRow> = {}): AttributedResultRow => ({ provider: 'META', campaignExternalId: 'c-ext', adGroupExternalId: null, adExternalId: null, orders: 2, creditedOrders: 2, returnedOrders: 0, movingOrders: 0, orderValue: 300, netRevenue: 250, ordersWithNetRevenue: 2, unknownRevenue: null, ...over });

function setup(rows: ProductEconomics[], result: AttributedResultRow[] = [credited()]) {
  const repository = {
    lineRule: vi.fn().mockResolvedValue({ discountNet: false, withoutTax: false }),
    returnSettingStamp: vi.fn().mockResolvedValue('off'),
    productEconomics: vi.fn().mockResolvedValue(rows),
    productReturnLoss: vi.fn().mockResolvedValue(new Map()),
    entityAdLinks: vi.fn().mockResolvedValue([{ entityId: 'c', adId: 'a', spend: 100, hasSpendRows: true, productId: 'p' }]),
    attributedResults: vi.fn().mockResolvedValue(result),
  };
  const service = new BreakEvenService(repository as never, stores, money, () => NOW);
  const read = async () => (await service.forEntities('s', 'CAMPAIGN', [{ id: 'c', providerEntityId: 'c-ext', provider: 'META', currency: 'EGP', spend: 100, providerRoas: 3 }], { from: '2026-03-10', to: '2026-03-16' })).get('c')!;
  return { repository, service, read };
}

describe('break-even while the line rule is switched (docs/ORDER_DISCOUNTS.md)', () => {
  it('is worked from the stored rows when nothing waits', async () => {
    // (1000 - 400) / 1000 = 0.6, less 100 / 1000 shipping = 0.5 left, so 2 back per 1 spent. Credited: 250 / 100 = 2.5.
    expect(await setup([economics()]).read()).toMatchObject({ breakEven: { roas: 2, marginRatio: 0.5, state: 'KNOWN' }, attributed: { roas: 2.5, state: 'KNOWN', unknownReason: null }, roasVsBreakEven: 0.25 });
  });

  it('is unknown for every product while one product waits, and says only that', async () => {
    const h = setup([economics(), economics({ productId: 'q', recalculatingLines: 3 })]);
    const contributions = await h.service.productContributions('s');
    expect([...contributions.values()].map((c) => [c.contributionRatio, c.unknownReason])).toEqual([[null, 'RECALCULATING'], [null, 'RECALCULATING']]);
    expect((await h.read()).breakEven).toMatchObject({ roas: null, cpa: null, marginRatio: null, state: 'UNKNOWN', missing: [{ code: 'RECALCULATING' }] });
  });

  it('is unknown for a product with a line that cannot be read, and does not ask for a cost', async () => {
    const h = setup([economics({ unreadableLines: 1, knownLines: 9 })]);
    expect((await h.service.productContributions('s')).get('p')).toMatchObject({ contributionRatio: null, unknownReason: 'UNREADABLE_LINES' });
    expect((await h.read()).breakEven).toMatchObject({ roas: null, state: 'UNKNOWN', missing: [{ code: 'UNREADABLE_LINES' }] });
  });

  it('gives no return on an ad while part of its revenue is unknown, and keeps the orders', async () => {
    for (const reason of ['RECALCULATING', 'UNREADABLE_LINES'] as const) {
      const { attributed, roasVsBreakEven } = await setup([economics()], [credited(), credited({ netRevenue: null, ordersWithNetRevenue: 0, unknownRevenue: reason })]).read();
      expect(attributed).toMatchObject({ roas: null, state: 'UNKNOWN', orders: 4, unknownReason: reason });
      expect(roasVsBreakEven).toBeNull();
    }
  });

  it('does not keep the inputs of the earlier rule for its minute after a switch', async () => {
    const h = setup([economics()]);
    await h.read();
    await h.read();
    expect(h.repository.productEconomics).toHaveBeenCalledTimes(1);
    h.repository.lineRule.mockResolvedValue({ discountNet: true, withoutTax: false });
    h.repository.productEconomics.mockResolvedValue([economics({ recalculatingLines: 10, knownLines: 0 })]);
    expect((await h.read()).breakEven.state).toBe('UNKNOWN');
    // Rebuilt a moment later: the "being recalculated" answer was not kept either. (1000 - 300 less discount) = 700: 0.4286 - 0.1 = 0.3286.
    h.repository.productEconomics.mockResolvedValue([economics({ revenue: 700, weightRevenue: 700 })]);
    expect((await h.read()).breakEven).toMatchObject({ marginRatio: 0.3286, state: 'KNOWN' });
  });
});

describe('net sales of credited orders, per product', () => {
  const service = (rows: unknown[]) =>
    new AdsService({ storeSettings: async () => ({ id: 's', currencyCode: 'EGP', ianaTimezone: 'UTC' }), productSales: async () => rows, firstPartyResults: async () => ({ ordersWithEvidence: 2, totalOrders: 2, rows: [] }) } as never);
  const sale = (productId: string, sales: number | null, over = {}) => ({ productId, title: productId, match: 'MATCHED', sales, unknownLines: sales === null ? 1 : 0, recalculatingLines: 0, ...over });

  it('is unknown, not a smaller amount, when a line behind it is', async () => {
    const result = await service([sale('a', null, { recalculatingLines: 1 }), sale('b', 50)]).productSales('s', { days: 7 } as never);
    expect(result).toMatchObject({ totals: { matched: null, mismatched: 0 }, recalculating: true, linesWithoutSales: 1 });
    expect(result.items.map((i) => [i.product.id, i.sales])).toEqual([['b', 50], ['a', null]]);
  });
});
