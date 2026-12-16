import { describe, expect, it } from 'vitest';
import { rightNowBoard, type RightNowShipment } from '../../../src/modules/shipments/right-now.js';
import type { RightNowStore } from '../../../src/modules/shipments/right-now.repository.js';
import { RightNowService } from '../../../src/modules/shipments/right-now.service.js';

const now = new Date('2026-12-16T12:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const s = (status: string, over: Partial<RightNowShipment> = {}): RightNowShipment => ({ status, kind: 'FORWARD', statusSince: daysAgo(1), codAmount: 100, currencyCode: 'EGP', ...over });

describe('Right now board (AHM-312)', () => {
  it('counts each group from its normalised status', () => {
    const board = rightNowBoard([s('EXCEPTION'), s('EXCEPTION'), s('OUT_FOR_DELIVERY'), s('IN_TRANSIT'), s('IN_TRANSIT'), s('IN_TRANSIT'), s('CREATED'), s('RETURN_IN_PROGRESS')], now);
    expect(Object.fromEntries(board.groups.map((g) => [g.group, g.count]))).toEqual({ WAITING_ON_YOU: 2, OUT_FOR_DELIVERY: 1, IN_TRANSIT: 3, NOT_PICKED_UP: 1, COMING_BACK: 1 });
    expect(board.open).toBe(8);
    expect(board.groups[0]!.group).toBe('WAITING_ON_YOU');
  });

  it('never shows finished shipments or cash collections', () => {
    const board = rightNowBoard([s('DELIVERED'), s('RETURNED'), s('CANCELLED'), s('DELIVERY_FAILED'), s('UNKNOWN'), s('IN_TRANSIT', { kind: 'CASH_COLLECTION' })], now);
    expect(board.open).toBe(0);
  });

  it('flags a group by how many shipments have waited longer than its limit', () => {
    const board = rightNowBoard([s('OUT_FOR_DELIVERY', { statusSince: daysAgo(5) }), s('OUT_FOR_DELIVERY', { statusSince: daysAgo(0) })], now);
    const group = board.groups.find((g) => g.group === 'OUT_FOR_DELIVERY')!;
    expect(group).toMatchObject({ oldestDays: 5, olderThanLimit: 1, olderThanDays: 2 });
    expect(board.groups.find((g) => g.group === 'COMING_BACK')).toMatchObject({ count: 0, oldestDays: null });
  });

  it('adds cash only where the amount is known and counts the rest, never adding them as 0', () => {
    const group = rightNowBoard([s('IN_TRANSIT', { codAmount: 250 }), s('IN_TRANSIT', { codAmount: null })], now).groups.find((g) => g.group === 'IN_TRANSIT')!;
    expect(group.cashToCollect).toEqual({ amount: 250, shipmentsWithAmount: 1, shipmentsWithoutAmount: 1, currency: 'EGP' });
  });
});

describe('RightNowService', () => {
  const store = (over: Partial<RightNowStore>): RightNowStore => ({ storeInfo: async () => ({ id: 'x' }), courierConnected: async () => true, openShipments: async () => [], unfulfilledOrders: async () => ({ unfulfilled: 4, partiallyFulfilled: 1 }), ...over });
  it('without a courier gives Shopify fulfilment only and says to connect one', async () => {
    const result = await new RightNowService(store({ courierConnected: async () => false }), () => now).read('x');
    expect(result).toMatchObject({ courierConnected: false, basis: 'SHOPIFY_FULFILMENT', shopify: { unfulfilled: 4, partiallyFulfilled: 1 } });
  });
  it('with a courier returns the board', async () => {
    const result = await new RightNowService(store({ openShipments: async () => [s('EXCEPTION')] }), () => now).read('x');
    expect(result).toMatchObject({ courierConnected: true, basis: 'COURIER', open: 1 });
  });
});
