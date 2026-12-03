import { describe, expect, it, vi } from 'vitest';

import type { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import {
  BusinessPerformanceService,
  refundedTotal,
} from '../../../src/modules/business-performance/business-performance.service.js';

const order = (over: Record<string, unknown> = {}) => ({
  shopifyOrderId: 'gid://shopify/Order/1',
  shopifyCreatedAt: new Date('2026-12-01T22:30:00.000Z'),
  cancelledAt: null,
  isTest: false,
  isB2B: false,
  displayFinancialStatus: 'PAID',
  displayFulfillmentStatus: 'UNFULFILLED',
  currencyCode: 'EGP',
  total: 1000,
  refundTotals: [] as Array<number | null>,
  ...over,
});

function setup(orders: ReturnType<typeof order>[], enabled = true) {
  const repository = {
    storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
    orders: vi.fn().mockResolvedValue(orders),
  } as unknown as BusinessPerformanceRepository;
  const service = new BusinessPerformanceService(
    repository,
    { isEnabled: vi.fn().mockResolvedValue(enabled) },
    () => new Date('2026-12-02T10:00:00Z'),
  );
  return { service, repository };
}

const range = { from: '2026-12-01', to: '2026-12-07', days: 7 };

describe('BusinessPerformanceService', () => {
  it('is not available until the store flag is on, and never reads orders when off', async () => {
    const { service, repository } = setup([], false);
    await expect(service.read('s1', range)).rejects.toMatchObject({ statusCode: 404 });
    expect(repository.orders).not.toHaveBeenCalled();
  });

  it('counts demand and Assumed revenue at order creation, in store-local days', async () => {
    const { service } = setup([
      order(),
      order({
        shopifyOrderId: 'gid://shopify/Order/2',
        displayFinancialStatus: 'PENDING',
        total: 500,
      }),
      order({ shopifyOrderId: 'gid://shopify/Order/3', isTest: true }),
    ]);
    const out = await service.read('s1', range);
    expect(out.orders).toMatchObject({ total: 3, demandEligible: 2, excludedTest: 1 });
    expect(out.revenue.expected).toEqual({ amount: 1500, unknownAmountOrders: 0 });
    // 22:30Z on Dec 1 is already Dec 2 in Cairo for both the event and cohort series.
    expect(out.series.cohort.map((b) => b.date)).toEqual(['2026-12-02']);
    expect(out.series.event.map((b) => b.date)).toEqual(['2026-12-02']);
  });

  it('keeps unknown amounts out of sums', async () => {
    const { service } = setup([order({ total: null })]);
    const out = await service.read('s1', range);
    expect(out.revenue.expected).toEqual({ amount: 0, unknownAmountOrders: 1 });
  });

  it('leaves other-currency orders out of amounts but counts them', async () => {
    const { service } = setup([
      order(),
      order({ shopifyOrderId: 'gid://shopify/Order/9', currencyCode: 'USD', total: 99 }),
    ]);
    const out = await service.read('s1', range);
    expect(out.orders.otherCurrency).toBe(1);
    expect(out.revenue.expected.amount).toBe(1000);
  });

  it('excludes cancelled orders from revenue but keeps demand', async () => {
    const { service } = setup([order({ cancelledAt: new Date('2026-12-02T08:00:00Z') })]);
    const out = await service.read('s1', range);
    expect(out.orders.demandEligible).toBe(1);
    expect(out.revenue.expected.amount).toBe(0);
  });
});

describe('refundedTotal', () => {
  it('sums known refunds, treats no refunds as zero, and keeps missing data Unknown', () => {
    expect(refundedTotal([10, 5], 'PARTIALLY_REFUNDED')).toBe(15);
    expect(refundedTotal([], 'PAID')).toBe(0);
    expect(refundedTotal([], 'REFUNDED')).toBeNull();
    expect(refundedTotal([10, null], 'PAID')).toBeNull();
  });
});
