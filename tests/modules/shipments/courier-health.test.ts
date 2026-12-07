import { describe, expect, it, vi } from 'vitest';

import {
  COURIER_HEALTH_THRESHOLDS,
  codMismatches,
  courierHealthItems,
  fulfilledWithoutShipment,
  shipmentsMissingFee,
  shipmentsWithoutOrder,
  stuckShipments,
  type OrderFact,
  type ShipmentFact,
} from '../../../src/modules/shipments/courier-health.js';
import { CourierHealthService } from '../../../src/modules/shipments/courier-health.service.js';

const NOW = new Date('2026-03-10T10:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const order = (over: Partial<OrderFact> = {}): OrderFact => ({ id: 'o1', name: '#1001', createdAt: ago(5), totalAmount: 500, currencyCode: 'EGP', ...over });
const shipment = (over: Partial<ShipmentFact> = {}): ShipmentFact => ({
  id: 's1', trackingNumber: 'T1', kind: 'FORWARD', status: 'DELIVERED', statusSince: ago(1), createdAt: ago(6), shippingFee: 45, codAmount: 500, currencyCode: 'EGP',
  linkedOrderId: 'o1', linkedOrderName: '#1001', linkedOrderTotal: 500, linkedOrderCurrency: 'EGP', ...over,
});

describe('courier health checks (AHM-212)', () => {
  it('fulfilled order with no shipment: only after the allowed days, linking to the order', () => {
    const item = fulfilledWithoutShipment([order(), order({ id: 'o2', name: '#1002', createdAt: ago(1) }), order({ id: 'o3', name: '#1003', createdAt: ago(3) })], NOW)!;
    expect(item).toMatchObject({ code: 'FULFILLED_ORDER_NO_SHIPMENT', severity: 'WARNING', count: 2 });
    expect(item.links).toEqual([{ type: 'ORDER', id: 'o1', label: '#1001', detail: 'Placed 5 days ago' }, { type: 'ORDER', id: 'o3', label: '#1003', detail: 'Placed 3 days ago' }]);
    expect(fulfilledWithoutShipment([order({ createdAt: ago(2) })], NOW)).toBeNull();
    expect(fulfilledWithoutShipment([], NOW)).toBeNull();
  });

  it('shipment with no order: waits the allowed days, skips cash collections and cancelled shipments, links the shipment', () => {
    const rows = [
      shipment({ id: 'a', linkedOrderId: null, createdAt: ago(3), trackingNumber: 'TA' }),
      shipment({ id: 'b', linkedOrderId: null, createdAt: ago(1) }),
      shipment({ id: 'c', linkedOrderId: null, createdAt: ago(5), kind: 'CASH_COLLECTION' }),
      shipment({ id: 'd', linkedOrderId: null, createdAt: ago(5), status: 'CANCELLED' }),
      shipment({ id: 'e', linkedOrderId: 'o1', createdAt: ago(9) }),
    ];
    const item = shipmentsWithoutOrder(rows, NOW)!;
    expect(item).toMatchObject({ code: 'SHIPMENT_NO_ORDER', count: 1 });
    expect(item.links[0]).toEqual({ type: 'SHIPMENT', id: 'a', label: 'TA', detail: 'Seen 3 days ago' });
    expect(shipmentsWithoutOrder(rows.slice(1, 2), NOW)).toBeNull();
  });

  it('stuck shipment: each open status has its own limit, finished and unknown statuses never count', () => {
    const rows = [
      shipment({ id: 'a', status: 'IN_TRANSIT', statusSince: ago(8) }),
      shipment({ id: 'b', status: 'IN_TRANSIT', statusSince: ago(7) }),
      shipment({ id: 'c', status: 'OUT_FOR_DELIVERY', statusSince: ago(3) }),
      shipment({ id: 'd', status: 'DELIVERED', statusSince: ago(60) }),
      shipment({ id: 'e', status: 'UNKNOWN', statusSince: ago(60) }),
    ];
    const item = stuckShipments(rows, NOW)!;
    expect(item).toMatchObject({ code: 'SHIPMENT_STUCK', count: 2 });
    expect(item.links.map((l) => [l.id, l.detail])).toEqual([['a', 'IN_TRANSIT for 8 days'], ['c', 'OUT_FOR_DELIVERY for 3 days']]);
    expect(stuckShipments(rows.slice(3), NOW)).toBeNull();
  });

  it('missing fee: finished delivery and return legs only, as INFO', () => {
    const rows = [
      shipment({ id: 'a', shippingFee: null }),
      shipment({ id: 'b', shippingFee: null, status: 'RETURNED', kind: 'RETURN_TO_SENDER' }),
      shipment({ id: 'c', shippingFee: null, status: 'IN_TRANSIT' }),
      shipment({ id: 'd', shippingFee: null, kind: 'CASH_COLLECTION' }),
      shipment({ id: 'e', shippingFee: 0 }),
    ];
    const item = shipmentsMissingFee(rows)!;
    expect(item).toMatchObject({ code: 'SHIPMENT_FEE_MISSING', severity: 'INFO', count: 2 });
    expect(item.links.map((l) => l.id)).toEqual(['a', 'b']);
    expect(shipmentsMissingFee([rows[4]!])).toBeNull();
  });

  it('COD mismatch: beyond the tolerance, same known currency, delivery legs only', () => {
    const rows = [
      shipment({ id: 'a', codAmount: 450 }),
      shipment({ id: 'b', codAmount: 500.5 }),
      shipment({ id: 'c', codAmount: 450, currencyCode: null }),
      shipment({ id: 'd', codAmount: 450, currencyCode: 'USD' }),
      shipment({ id: 'e', codAmount: 450, kind: 'CUSTOMER_RETURN' }),
      shipment({ id: 'f', codAmount: null }),
      shipment({ id: 'g', codAmount: 450, linkedOrderId: null, linkedOrderTotal: null }),
      shipment({ id: 'h', codAmount: 0 }),
    ];
    const item = codMismatches(rows)!;
    expect(item).toMatchObject({ code: 'COD_AMOUNT_MISMATCH', count: 2 });
    expect(item.links.map((l) => l.id)).toEqual(['a', 'h']);
    expect(item.links[0]!.detail).toBe('Courier collects 450 EGP, order #1001 is 500 EGP');
    expect(codMismatches([rows[1]!, rows[2]!, rows[3]!])).toBeNull();
  });

  it('lists only the first rows with links but counts them all', () => {
    const many = Array.from({ length: 25 }, (_, i) => order({ id: `o${i}`, name: `#${i}` }));
    const item = fulfilledWithoutShipment(many, NOW)!;
    expect(item).toMatchObject({ count: 25, truncated: true });
    expect(item.links).toHaveLength(COURIER_HEALTH_THRESHOLDS.maxListed);
  });

  it('returns no items for healthy data', () => {
    expect(courierHealthItems({ now: NOW, orders: [], shipments: [shipment()] })).toEqual([]);
  });
});

describe('courier health service (AHM-212)', () => {
  const store = { id: 's', ianaTimezone: 'Africa/Cairo' };
  it('has nothing to compare without a courier connection, and reads no rows', async () => {
    const repo = { storeInfo: vi.fn().mockResolvedValue(store), courierConnectedSince: vi.fn().mockResolvedValue(null), fulfilledOrdersWithoutShipment: vi.fn(), candidateShipments: vi.fn() };
    const out = await new CourierHealthService(repo, () => NOW).read('s');
    expect(out).toMatchObject({ courierConnected: false, items: [] });
    expect(repo.fulfilledOrdersWithoutShipment).not.toHaveBeenCalled();
  });

  it('checks orders from the connection day and returns every item', async () => {
    const since = ago(30);
    const repo = {
      storeInfo: vi.fn().mockResolvedValue(store),
      courierConnectedSince: vi.fn().mockResolvedValue(since),
      fulfilledOrdersWithoutShipment: vi.fn().mockResolvedValue([order()]),
      candidateShipments: vi.fn().mockResolvedValue([shipment({ id: 'x', linkedOrderId: null, createdAt: ago(4) })]),
    };
    const out = await new CourierHealthService(repo, () => NOW).read('s');
    expect(repo.fulfilledOrdersWithoutShipment).toHaveBeenCalledWith('s', since, ago(3));
    expect(out).toMatchObject({ courierConnected: true, coverage: { ordersFrom: since.toISOString(), ordersChecked: 1, shipmentsChecked: 1, mayBeIncomplete: false } });
    expect((out as { items: Array<{ code: string }> }).items.map((i) => i.code)).toEqual(['FULFILLED_ORDER_NO_SHIPMENT', 'SHIPMENT_NO_ORDER']);
  });

  it('404s an unknown store', async () => {
    const repo = { storeInfo: vi.fn().mockResolvedValue(null), courierConnectedSince: vi.fn(), fulfilledOrdersWithoutShipment: vi.fn(), candidateShipments: vi.fn() };
    await expect(new CourierHealthService(repo, () => NOW).read('s')).rejects.toMatchObject({ statusCode: 404 });
  });
});
