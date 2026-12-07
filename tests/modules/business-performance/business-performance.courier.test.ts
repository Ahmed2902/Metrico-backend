import { describe, expect, it, vi } from 'vitest';

import type { BusinessPerformanceRepository } from '../../../src/modules/business-performance/business-performance.repository.js';
import { BusinessPerformanceService } from '../../../src/modules/business-performance/business-performance.service.js';

type Shipment = {
  kind: string;
  status: string;
  statusOccurredAt: Date | null;
  successorShipmentId: string | null;
  everDelivered: boolean;
  deliveredAt?: Date | null;
};
const at = (iso: string) => new Date(`${iso}T10:00:00.000Z`);
const shipment = (over: Partial<Shipment> = {}): Shipment => ({
  kind: 'FORWARD',
  status: 'IN_TRANSIT',
  statusOccurredAt: at('2026-12-03'),
  successorShipmentId: null,
  everDelivered: false,
  ...over,
});
let n = 0;
const order = (over: Record<string, unknown> = {}, shipments: Shipment[] = []) => ({
  shopifyOrderId: `gid://shopify/Order/${++n}`,
  shopifyCreatedAt: at('2026-12-02'),
  cancelledAt: null,
  isTest: false,
  isB2B: false,
  displayFinancialStatus: 'PAID',
  displayFulfillmentStatus: 'FULFILLED',
  currencyCode: 'EGP',
  total: 1000,
  refundTotals: [] as Array<number | null>,
  shipments,
  ...over,
});

function setup(orders: ReturnType<typeof order>[], connectedAt: string | null = '2026-12-01') {
  const repository = {
    storeSettings: vi.fn().mockResolvedValue({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
    orders: vi.fn().mockResolvedValue(orders),
    courierConnection: vi.fn().mockResolvedValue(connectedAt ? { createdAt: at(connectedAt) } : null),
  } as unknown as BusinessPerformanceRepository;
  return new BusinessPerformanceService(repository, () => new Date('2026-12-10T10:00:00Z'));
}
const range = { from: '2026-12-01', to: '2026-12-10', days: 10 };
const delivered = (day: string) => shipment({ status: 'DELIVERED', statusOccurredAt: at(day), everDelivered: true });

describe('courier-confirmed revenue (AHM-210)', () => {
  it('recognises delivered revenue on the courier delivery date, and the cohort on the order date', async () => {
    const out = await setup([order({}, [delivered('2026-12-05')])]).read('s', range);
    expect(out.revenue.byState.DELIVERED).toMatchObject({ orders: 1, amount: 1000 });
    expect(out.series.event.map((b) => [b.date, b.expectedAmount])).toEqual([['2026-12-05', 1000]]);
    expect(out.series.cohort.map((b) => [b.date, b.expectedAmount])).toEqual([['2026-12-02', 1000]]);
    expect(out.courier).toMatchObject({ mode: 'bosta', confirmedDelivered: 1, switchDate: '2026-12-01' });
    expect(out.stateLabels.DELIVERED).toBe('Courier-confirmed');
  });

  it('keeps an order Pending until the courier reports', async () => {
    const out = await setup([order({}, [shipment()])]).read('s', range);
    expect(out.revenue.byState.PENDING_UNVERIFIED).toMatchObject({ orders: 1 });
    expect(out.courier).toMatchObject({ pendingWithCourier: 1 });
  });

  it('keeps orders created before the connection Assumed, with the switch date recorded', async () => {
    const out = await setup([order({ shopifyCreatedAt: at('2026-11-20') })], '2026-12-01').read('s', {
      from: '2026-11-15',
      to: '2026-12-10',
      days: 26,
    });
    expect(out.revenue.byState.ASSUMED).toMatchObject({ orders: 1, amount: 1000 });
    expect(out.revenue.byState.PENDING_UNVERIFIED).toBeUndefined();
    expect(out.courier).toMatchObject({ assumedBeforeConnection: 1, switchDate: '2026-12-01' });
  });

  it('lets the courier correct an order created before the connection', async () => {
    const out = await setup([order({ shopifyCreatedAt: at('2026-11-20') }, [delivered('2026-11-25')])], '2026-12-01').read('s', {
      from: '2026-11-15',
      to: '2026-12-10',
      days: 26,
    });
    expect(out.revenue.byState.DELIVERED).toMatchObject({ orders: 1 });
  });

  it('reverses a returned order on the return date and keeps the earlier delivery in the event series', async () => {
    const returned = shipment({ status: 'RETURNED', statusOccurredAt: at('2026-12-08'), everDelivered: true, deliveredAt: at('2026-12-04') });
    const out = await setup([order({}, [returned])]).read('s', range);
    expect(out.revenue.byState.EXCLUDED).toMatchObject({ orders: 1, amount: 1000 });
    expect(out.revenue.expected.amount).toBe(0);
    const byDate = Object.fromEntries(out.series.event.map((b) => [b.date, b]));
    expect(byDate['2026-12-08']?.byState.EXCLUDED?.amount).toBe(1000);
    expect(byDate['2026-12-04']?.byState.DELIVERED?.amount).toBe(1000);
    expect(out.series.cohort.map((b) => b.date)).toEqual(['2026-12-02']);
  });

  it('does not count a Shopify refund and a Bosta return twice, and keeps both pieces of evidence', async () => {
    const returned = shipment({ status: 'RETURNED', statusOccurredAt: at('2026-12-08'), everDelivered: true });
    const out = await setup([order({ refundTotals: [1000], displayFinancialStatus: 'REFUNDED' }, [returned])]).read('s', range);
    expect(out.revenue.byState.EXCLUDED).toMatchObject({ orders: 1, amount: 1000 });
    expect(out.reconciliation).toMatchObject({
      courierReversedAmount: 1000,
      alsoRefundedInShopify: 1,
      orders: [{ courierOutcome: 'RETURNED', shopifyRefund: 'FULL', reversedAmount: 1000, reversalDate: '2026-12-08' }],
    });
  });

  it('shows delivery and reversal on separate days for a customer return', async () => {
    const shipments = [
      delivered('2026-12-04'),
      shipment({ kind: 'CUSTOMER_RETURN', status: 'RETURNED', statusOccurredAt: at('2026-12-09') }),
    ];
    const out = await setup([order({}, shipments)]).read('s', range);
    const byDate = Object.fromEntries(out.series.event.map((b) => [b.date, b]));
    expect(byDate['2026-12-04']?.byState.DELIVERED?.amount).toBe(1000);
    expect(byDate['2026-12-09']?.byState.EXCLUDED?.amount).toBe(1000);
    expect(out.revenue.expected.amount).toBe(0);
  });

  it('flags a delivered order that Shopify shows as fully refunded instead of hiding it', async () => {
    const out = await setup([order({ refundTotals: [1000] }, [delivered('2026-12-05')])]).read('s', range);
    expect(out.reconciliation?.deliveredButFullyRefunded).toBe(1);
  });

  it('counts a cancelled shipment as excluded revenue', async () => {
    const out = await setup([order({}, [shipment({ status: 'CANCELLED' })])]).read('s', range);
    expect(out.revenue.byState.EXCLUDED).toMatchObject({ orders: 1 });
  });

  it('does not put a delivery with no courier date on the event timeline, and says so', async () => {
    const out = await setup([order({}, [shipment({ status: 'DELIVERED', statusOccurredAt: null, everDelivered: true })])]).read('s', range);
    expect(out.revenue.byState.DELIVERED).toMatchObject({ orders: 1 });
    expect(out.series.event).toEqual([]);
    expect(out.courier).toMatchObject({ confirmedWithoutDate: 1 });
  });

  it('runs nothing courier-related without a connection', async () => {
    const out = await setup([order()], null).read('s', range);
    expect(out.courier).toEqual({ mode: 'none', switchDate: null });
    expect(out.reconciliation).toBeNull();
    expect(out.revenue.byState.ASSUMED).toMatchObject({ orders: 1 });
  });
});
