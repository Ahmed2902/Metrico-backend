import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { VatSwitchService } from '../../../src/modules/costs/vat-switch.service.js';

const NOW = new Date('2027-01-10T03:00:00Z');
const SINCE = new Date('2025-12-06T03:00:00Z');
const before = new Date('2026-12-01T00:00:00Z');
const after = new Date('2027-01-02T00:00:00Z');

function setup(over: { readAt?: Date | null; attemptAt?: Date | null; running?: boolean; unread?: number; contradicting?: number; undecided?: string[] } = {}) {
  const readAt = over.readAt === undefined ? after : over.readAt;
  const repository = {
    undecided: vi.fn(async () => over.undecided ?? ['s1']),
    orderHistory: vi.fn(async () => ({ readAt, attemptAt: over.attemptAt === undefined ? readAt : over.attemptAt, running: over.running ?? false })),
  };
  const unreadOrders = over.unread ?? 0;
  const flags = {
    taxReadiness: vi.fn(async () => ({ orders: 1000, unreadOrders, days: 400, since: SINCE, ready: unreadOrders <= 10 })),
    startSalesWithoutTax: vi.fn(async () => true),
  };
  const refunds = vi.fn(async () => ({ checked: 40, contradicting: over.contradicting ?? 0 }));
  const shopify = { startOrderHistoryBackfill: vi.fn(async () => ({}) as never) };
  return { service: new VatSwitchService(repository, flags, refunds, shopify, () => NOW), repository, flags, refunds, shopify };
}

describe('VAT is taken out by itself, store by store (AHM-326)', () => {
  it('moves a store whose orders have their tax read and whose refunds agree', async () => {
    const { service, flags, refunds, shopify } = setup();
    expect(await service.process('s1')).toBe('ON');
    expect(refunds).toHaveBeenCalledWith('s1', SINCE);
    expect(flags.startSalesWithoutTax).toHaveBeenCalledWith('s1');
    expect(shopify.startOrderHistoryBackfill).not.toHaveBeenCalled();
  });

  it('does nothing while the orders are being read, or before they were ever read', async () => {
    const reading = setup({ readAt: before, attemptAt: new Date('2027-01-10T02:00:00Z'), running: true });
    expect(await reading.service.process('s1')).toBe('READING');
    const fresh = setup({ readAt: null });
    expect(await fresh.service.process('s1')).toBe('NOT_IMPORTED');
    for (const s of [reading, fresh]) expect(s.flags.startSalesWithoutTax).not.toHaveBeenCalled();
  });

  it('reads the history again, once, for a store that was imported without the tax', async () => {
    const old = setup({ readAt: before, unread: 900 });
    expect(await old.service.process('s1')).toBe('READING');
    expect(old.shopify.startOrderHistoryBackfill).toHaveBeenCalledTimes(1);
    // A read that failed an hour ago waits; one from the day before is tried again.
    const failed = setup({ readAt: before, attemptAt: new Date('2027-01-10T02:00:00Z'), unread: 900 });
    await failed.service.process('s1');
    expect(failed.shopify.startOrderHistoryBackfill).not.toHaveBeenCalled();
    const yesterday = setup({ readAt: before, attemptAt: new Date('2027-01-09T03:00:00Z'), unread: 900 });
    await yesterday.service.process('s1');
    expect(yesterday.shopify.startOrderHistoryBackfill).toHaveBeenCalledTimes(1);
    // A read that never reported its end does not hold the store for ever.
    const stuck = setup({ readAt: before, attemptAt: new Date('2027-01-07T00:00:00Z'), running: true, unread: 900 });
    await stuck.service.process('s1');
    expect(stuck.shopify.startOrderHistoryBackfill).toHaveBeenCalledTimes(1);
  });

  it('keeps the numbers as they were when the tax is still missing after that, or a refund does not hold its tax', async () => {
    const unread = setup({ unread: 11 });
    expect(await unread.service.process('s1')).toBe('TAX_NOT_READ');
    expect(unread.shopify.startOrderHistoryBackfill).not.toHaveBeenCalled();
    const refunds = setup({ contradicting: 1 });
    expect(await refunds.service.process('s1')).toBe('REFUNDS_DISAGREE');
    for (const s of [unread, refunds]) expect(s.flags.startSalesWithoutTax).not.toHaveBeenCalled();
  });

  it('a store that fails does not hold up the next one', async () => {
    const { service, flags, shopify, repository } = setup({ undecided: ['broken', 's2'] });
    flags.taxReadiness.mockRejectedValueOnce(new Error('timeout'));
    expect(await service.processAll()).toEqual({ s2: 'ON' });
    repository.orderHistory.mockResolvedValue({ readAt: before, attemptAt: before, running: false });
    flags.taxReadiness.mockResolvedValue({ orders: 10, unreadOrders: 9, days: 400, since: SINCE, ready: false });
    shopify.startOrderHistoryBackfill.mockRejectedValue(new AppError('No scope', 403, 'SHOPIFY_ORDER_SCOPE_REQUIRED'));
    expect(await service.process('s1')).toBe('READ_FAILED');
  });
});
