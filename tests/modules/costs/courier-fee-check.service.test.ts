import { describe, expect, it, vi } from 'vitest';

import { CourierFeeCheckService } from '../../../src/modules/costs/courier-fee-check.service.js';
import type { FeeShipment } from '../../../src/modules/costs/courier-fee-check.js';
import { EMPTY_RATES, type RateCardRow } from '../../../src/modules/costs/courier-rate-card.js';

const NOW = () => new Date('2026-12-10T10:00:00Z');
const card: RateCardRow = { id: 'c', currencyCode: 'EGP', effectiveFrom: new Date('2026-11-01T00:00:00Z'), effectiveUntil: null, defaults: { ...EMPTY_RATES, deliveryFee: 60 }, regions: {} };
const shipment = (over: Partial<FeeShipment> = {}): FeeShipment => ({
  id: 's1', trackingNumber: 'T1', kind: 'FORWARD', status: 'DELIVERED', createdAt: new Date('2026-12-02T10:00:00Z'), shippingFee: 90, codFee: null, codAmount: null,
  currencyCode: 'EGP', orderId: 'o1', orderName: '#1001', regionKey: 'EG-C', regionName: 'Cairo', ...over,
});
const make = (opts: { cards?: RateCardRow[]; connected?: boolean; shipments?: FeeShipment[] }) => {
  const shipments = vi.fn().mockResolvedValue(opts.shipments ?? []);
  const service = new CourierFeeCheckService(
    { shipments },
    { storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), hasActiveCourier: async () => opts.connected ?? true, cards: async () => (opts.cards ?? []) as never },
    NOW,
  );
  return { service, shipments };
};

describe('courier fee check service (AHM-275)', () => {
  it('without a courier it reads nothing and says a courier is needed', async () => {
    const { service, shipments } = make({ connected: false, cards: [card] });
    const out = await service.read('store', { days: 30 });
    expect(out).toMatchObject({ state: 'NO_COURIER', flags: [], needsRateCard: false });
    expect(shipments).not.toHaveBeenCalled();
  });

  it('with a courier but no rate card there are no flags and the merchant is asked to add one', async () => {
    const { service, shipments } = make({ cards: [], shipments: [shipment()] });
    const out = await service.read('store', { days: 30 });
    expect(out).toMatchObject({ state: 'NO_RATE_CARD', flags: [], needsRateCard: true });
    expect(out.note).toMatch(/Add the fees/);
    expect(shipments).not.toHaveBeenCalled();
  });

  it('flags a charge above the rate and labels the check built, mocked', async () => {
    const { service } = make({ cards: [card], shipments: [shipment()] });
    const out = await service.read('store', { days: 30 });
    expect(out.state).toBe('CHECKED');
    expect(out.flags).toHaveLength(1);
    expect(out.flags[0]).toMatchObject({ type: 'DELIVERY_FEE_ABOVE_RATE', expected: 60, charged: 90, difference: 30, orderName: '#1001' });
    expect(out.totals.byCurrency).toEqual([{ currencyCode: 'EGP', flags: 1, overcharged: 30 }]);
    expect(out.verification).toMatchObject({ state: 'UNVERIFIED', label: 'Built, mocked' });
  });

  it('reads the store-local window of the last N days', async () => {
    const { service, shipments } = make({ cards: [card] });
    const out = await service.read('store', { days: 7 });
    expect(out.range).toMatchObject({ from: '2026-12-04', to: '2026-12-10', timezone: 'Africa/Cairo' });
    const [, from, to] = shipments.mock.calls[0]!;
    expect((from as Date).toISOString()).toBe('2026-12-03T22:00:00.000Z');
    expect((to as Date).getTime()).toBeGreaterThan((from as Date).getTime());
  });

  it('says nothing was compared when no parcel had both a fee and a rate', async () => {
    const { service } = make({ cards: [card], shipments: [shipment({ shippingFee: null })] });
    const out = await service.read('store', { days: 30 });
    expect(out.flags).toEqual([]);
    expect(out.note).toMatch(/nothing was compared/);
  });
});
