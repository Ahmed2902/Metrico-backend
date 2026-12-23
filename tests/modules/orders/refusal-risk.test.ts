import { describe, expect, it } from 'vitest';

import { refusalRisk, type PastOrder } from '../../../src/modules/orders/refusal-risk.js';
import { RefusalRiskService } from '../../../src/modules/orders/refusal-risk.service.js';

const day = (n: number) => new Date(Date.UTC(2026, 10, n));
const open = (buyer: string | null, id = 'new') => ({ id, name: `#${id}`, createdAt: day(30), buyer });
const past = (id: string, outcome: 'ok' | 'refused' | 'moving' | 'cancelled', n = 1, reasonText: string | null = null, buyer = 'b1'): PastOrder => ({
  id, buyer, createdAt: day(n), reasonText,
  shipments: [{ kind: 'FORWARD', status: ({ ok: 'DELIVERED', refused: 'RETURNED', moving: 'IN_TRANSIT', cancelled: 'CANCELLED' } as const)[outcome], statusOccurredAt: day(n), everDelivered: outcome === 'ok', deliveredAt: null }],
});

describe('refusal risk', () => {
  it('counts refusals out of the finished orders of the same buyer', () => {
    const [row] = refusalRisk([open('b1')], [past('1', 'refused'), past('2', 'refused', 2), past('3', 'ok', 3), past('4', 'moving', 4), past('5', 'cancelled', 5), past('6', 'refused', 6, null, 'b2')]);
    expect(row).toMatchObject({ refusedOrders: 2, finishedOrders: 3, label: 'Refused before: 2 of last 3' });
    expect(JSON.stringify(row)).not.toContain('b1');
  });
  it('does not blame the buyer for the courier or the store', () => {
    expect(refusalRisk([open('b1')], [past('1', 'refused', 1, 'Delayed by courier'), past('2', 'refused', 2, 'Damaged product')])).toEqual([]);
    expect(refusalRisk([open('b1')], [past('1', 'refused', 1, 'Customer refused')])).toHaveLength(1);
  });
  it('leaves out one refusal among many, new buyers and guests', () => {
    expect(refusalRisk([open('b1')], [past('1', 'refused'), ...[2, 3, 4].map((n) => past(String(n), 'ok', n))])).toEqual([]);
    expect(refusalRisk([open('b9'), open(null, 'guest')], [past('1', 'refused')])).toEqual([]);
  });
  it('says why it cannot answer instead of an empty all-clear', async () => {
    const service = (courierConnected: boolean, buyer: string | null) => new RefusalRiskService({ store: async () => ({ courierConnected }), openCodOrders: async () => ({ orders: [open(buyer)], truncated: false }), history: async () => [] });
    expect(await service(false, 'b1').read('s')).toMatchObject({ state: 'NEEDS_COURIER', openCodOrders: null });
    expect(await service(true, null).read('s')).toMatchObject({ state: 'UNKNOWN', buyerUnknown: 1 });
    expect(await service(true, 'b1').read('s')).toMatchObject({ state: 'AVAILABLE', orders: [] });
  });
});
