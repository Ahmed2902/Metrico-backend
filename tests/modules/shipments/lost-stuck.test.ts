import { describe, expect, it } from 'vitest';
import { lostAndStuck, lostStuckKind, type LostStuckShipment } from '../../../src/modules/shipments/lost-stuck.js';
import { LostStuckService } from '../../../src/modules/shipments/lost-stuck.service.js';
import { scrubMoney } from '../../../src/modules/stores/money-access.js';

const now = new Date('2026-12-15T12:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const shipment = (over: Partial<LostStuckShipment>): LostStuckShipment => ({
  id: 's1', trackingNumber: 'T1', status: 'IN_TRANSIT', rawStatusLabel: 'In transit', rawState: null, statusSince: daysAgo(10),
  codAmount: 500, currencyCode: 'EGP', orderId: 'o1', orderName: '#1001', lastEvent: null, ...over,
});
const costs = (entries: Record<string, number | null>) => new Map(Object.entries(entries).map(([id, total]) => [id, { total, currency: 'EGP' }]));

describe('lostStuckKind', () => {
  it('flags an open shipment past its status limit and leaves a recent one alone', () => {
    expect(lostStuckKind(shipment({ statusSince: daysAgo(8) }), now)).toBe('STUCK');
    expect(lostStuckKind(shipment({ statusSince: daysAgo(3) }), now)).toBeNull();
  });
  it('flags a courier status that says lost or damaged, whatever its age', () => {
    expect(lostStuckKind(shipment({ rawStatusLabel: 'Lost or damaged', statusSince: daysAgo(1) }), now)).toBe('LOST_OR_DAMAGED');
  });
  it('ignores finished shipments', () => {
    expect(lostStuckKind(shipment({ status: 'DELIVERED' }), now)).toBeNull();
    expect(lostStuckKind(shipment({ status: 'RETURNED', rawStatusLabel: 'Lost' }), now)).toBeNull();
  });
});

describe('lostAndStuck', () => {
  it('adds product cost and cash at stake, lost parcels first', () => {
    const { rows, totals } = lostAndStuck(
      [shipment({ id: 'a', orderId: 'o1' }), shipment({ id: 'b', orderId: 'o2', rawStatusLabel: 'Lost or damaged', codAmount: 300 })],
      costs({ o1: 200, o2: 100 }),
      now,
    );
    expect(rows.map((r) => r.shipmentId)).toEqual(['b', 'a']);
    expect(rows[0]!.amountAtStake).toBe(400);
    expect(rows[1]!.amountAtStake).toBe(700);
    expect(totals).toMatchObject({ parcels: 2, lostOrDamaged: 1, stuck: 1, amountAtStake: 1100, unknownParcels: 0 });
  });

  it('is Unknown, never 0, when a product cost is Unknown', () => {
    const { rows, totals } = lostAndStuck([shipment({ id: 'a', orderId: 'o1' }), shipment({ id: 'b', orderId: 'o2' })], costs({ o1: 200, o2: null }), now);
    expect(rows.find((r) => r.shipmentId === 'b')!.amountAtStake).toBeNull();
    expect(totals.amountAtStake).toBeNull();
    expect(totals.knownAmountAtStake).toBe(700);
    expect(totals.unknownParcels).toBe(1);
  });

  it('is Unknown, never the product cost alone, when nobody gave the cash of the parcel', () => {
    const { rows, totals } = lostAndStuck([shipment({ id: 'a', orderId: 'o1', codAmount: null }), shipment({ id: 'b', orderId: 'o2', codAmount: 0 })], costs({ o1: 200, o2: 100 }), now);
    expect(rows.find((r) => r.shipmentId === 'a')!.amountAtStake).toBeNull();
    expect(rows.find((r) => r.shipmentId === 'b')!.amountAtStake).toBe(100);
    expect(totals).toMatchObject({ amountAtStake: null, knownAmountAtStake: 100, unknownParcels: 1 });
  });

  it('is Unknown when the shipment has no linked order', () => {
    const { rows } = lostAndStuck([shipment({ orderId: null, orderName: null })], costs({}), now);
    expect(rows[0]!.amountAtStake).toBeNull();
  });

  it('an empty list has nothing at stake', () => {
    expect(lostAndStuck([], costs({}), now).totals).toMatchObject({ parcels: 0, amountAtStake: 0 });
  });

  it('hides the money from a Viewer', () => {
    const { rows, totals } = lostAndStuck([shipment({})], costs({ o1: 200 }), now);
    const seen = scrubMoney({ totals, items: rows }) as { totals: Record<string, unknown>; items: Array<Record<string, unknown>> };
    expect(seen.totals.amountAtStake).toBeNull();
    expect(seen.totals.knownAmountAtStake).toBeNull();
    expect(seen.items[0]!.amountAtStake).toBeNull();
    expect(seen.items[0]!.productCost).toBeNull();
    expect(seen.items[0]!.codAmount).toBeNull();
  });
});

describe('LostStuckService', () => {
  const store = { id: 'st', ianaTimezone: 'Africa/Cairo' };
  it('says to connect a courier when none is connected', async () => {
    const service = new LostStuckService(
      { courierConnected: async () => false, storeInfo: async () => store, candidates: async () => [] },
      { orderCogsTotals: async () => new Map() },
      () => now,
    );
    const result = await service.read('st');
    expect(result).toMatchObject({ courierConnected: false, items: [] });
  });

  it('a shipment that moved on drops off the list on the next read', async () => {
    let candidates = [shipment({ id: 'a' })];
    const service = new LostStuckService(
      { courierConnected: async () => true, storeInfo: async () => store, candidates: async () => candidates },
      { orderCogsTotals: async () => costs({ o1: 100 }) },
      () => now,
    );
    expect(((await service.read('st')) as { total: number }).total).toBe(1);
    candidates = [shipment({ id: 'a', status: 'OUT_FOR_DELIVERY', statusSince: daysAgo(0) })];
    expect(((await service.read('st')) as { total: number }).total).toBe(0);
  });
});
