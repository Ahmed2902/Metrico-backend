import { describe, expect, it, vi } from 'vitest';

import { NOT_READY, ROLLOUT_KEYS } from '../../../src/modules/feature-flags/feature-flags.js';
import type { FeatureFlagRepository } from '../../../src/modules/feature-flags/feature-flags.repository.js';
import { FeatureFlagService } from '../../../src/modules/feature-flags/feature-flags.service.js';

function setup(rows = [] as Array<{ key: string; enabled: boolean }>) {
  const repository = {
    list: vi.fn().mockResolvedValue(rows),
    set: vi.fn().mockResolvedValue({ previous: null, next: true }),
    ordersWithUnreadTax: vi.fn().mockResolvedValue({ orders: 200, unread: 57 }),
  } as unknown as FeatureFlagRepository;
  return { service: new FeatureFlagService(repository), repository };
}

describe('FeatureFlagService', () => {
  it('lists every registered key, off by default but for the ad spend check', async () => {
    const flags = await setup().service.list('s1');
    expect(Object.keys(flags)).toEqual([...ROLLOUT_KEYS]);
    expect(ROLLOUT_KEYS.filter((key) => flags[key])).toEqual(['ad-spend-freshness']);
  });

  it('reports only the store override that is on', async () => {
    const { service } = setup([{ key: 'inventory-read', enabled: true }]);
    expect(await service.isEnabled('s1', 'inventory-read')).toBe(true);
    expect(await service.isEnabled('s1', 'frontend-read-path')).toBe(false);
  });

  it('uses the default on unreadable state, and is off for unknown keys', async () => {
    const { service, repository } = setup();
    expect(await service.isEnabled('s1', 'made-up')).toBe(false);
    (repository.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('db'));
    expect(await service.isEnabled('s1', 'inventory-read')).toBe(false);
    // On for every store, so a failed read must not bring the wrong zeros back.
    expect(await service.isEnabled('s1', 'ad-spend-freshness')).toBe(true);
  });

  it('the strict check throws when the state cannot be read, and otherwise answers the same', async () => {
    const { service, repository } = setup([{ key: 'expenses', enabled: true }]);
    expect(await service.isEnabledOrThrow('s1', 'expenses')).toBe(true);
    expect(await service.isEnabledOrThrow('s1', 'inventory-read')).toBe(false);
    (repository.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('db'));
    await expect(service.isEnabledOrThrow('s1', 'expenses')).rejects.toThrow('db');
  });

  it('rejects writes for unregistered keys without touching storage', async () => {
    const { service, repository } = setup();
    await expect(service.set('s1', 'made-up', true, 'u1')).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(repository.set).not.toHaveBeenCalled();
  });

  it('writes registered keys with the actor', async () => {
    const { service, repository } = setup();
    await service.set('s1', 'inventory-read', true, 'u1');
    expect(repository.set).toHaveBeenCalledWith('s1', 'inventory-read', true, 'u1');
    expect(await service.set('s1', 'inventory-read', true, 'u1')).toEqual({ previous: null, next: true });
  });

  it('has no key that is not ready any more, and switches the discount rule on by itself', async () => {
    expect(NOT_READY).toEqual({});
    const { service, repository } = setup();
    await service.set('s1', 'order-discount-net', true, 'owner');
    expect(repository.set).toHaveBeenCalledWith('s1', 'order-discount-net', true, 'owner');
  });

  it('refuses a key that is not ready, for an owner too, and always lets it be switched off', async () => {
    const { repository } = setup();
    const service = new FeatureFlagService(repository, { expenses: 'Not ready.' });
    await expect(service.set('s1', 'expenses', true, 'owner')).rejects.toMatchObject({ statusCode: 409, code: 'ROLLOUT_NOT_READY' });
    expect(repository.set).not.toHaveBeenCalled();
    await service.set('s1', 'expenses', false, 'owner');
    expect(repository.set).toHaveBeenCalledWith('s1', 'expenses', false, 'owner');
  });

  it('switches nothing on without the refund check', async () => {
    const { repository } = setup([{ key: 'order-discount-net', enabled: true }]);
    Object.assign(repository, { ordersWithUnreadTax: vi.fn().mockResolvedValue({ orders: 1, unread: 0 }) });
    await expect(new FeatureFlagService(repository).set('s1', 'sales-without-tax', true, 'u')).rejects.toThrow('not connected');
    expect(repository.set).not.toHaveBeenCalled();
  });

  describe('sales without tax, once it is ready', () => {
    const discounts = { key: 'order-discount-net', enabled: true };
    const ready = (rows: Array<{ key: string; enabled: boolean }>, count = { orders: 1000, unread: 10 }, refunds = { checked: 4, contradicting: 0 }) => {
      const { repository } = setup(rows);
      const ordersWithUnreadTax = vi.fn().mockResolvedValue(count);
      Object.assign(repository, { ordersWithUnreadTax });
      const refundCheck = vi.fn().mockResolvedValue(refunds);
      return { service: new FeatureFlagService(repository, {}, () => new Date('2027-02-05T00:00:00Z'), refundCheck), repository, ordersWithUnreadTax, refundCheck };
    };

    it('needs the discount rule', async () => {
      const { service, repository } = ready([]);
      await expect(service.set('s1', 'sales-without-tax', true, 'u')).rejects.toMatchObject({ statusCode: 409, code: 'ROLLOUT_NOT_READY' });
      expect(repository.set).not.toHaveBeenCalled();
    });

    it('is refused above 1% of orders with unread tax, with the numbers, and allowed at 1%', async () => {
      const many = ready([discounts], { orders: 1000, unread: 11 });
      await expect(many.service.set('s1', 'sales-without-tax', true, 'u')).rejects.toMatchObject({ code: 'ROLLOUT_NOT_READY', details: { orders: 1000, unreadOrders: 11, days: 400 } });
      expect(many.repository.set).not.toHaveBeenCalled();
      const few = ready([discounts]);
      expect(await few.service.set('s1', 'sales-without-tax', true, 'u')).toMatchObject({ next: true, details: { orders: 1000, unreadOrders: 10, days: 400 } });
      // 400 days before 5 February 2027.
      expect(few.ordersWithUnreadTax).toHaveBeenCalledWith('s1', new Date('2026-01-01T00:00:00Z'));
      expect(few.repository.set).toHaveBeenCalledWith('s1', 'sales-without-tax', true, 'u');
    });

    it('is refused when one refund of the store does not hold its tax, and says how many were checked', async () => {
      const { service, repository, refundCheck } = ready([discounts], { orders: 1000, unread: 0 }, { checked: 3, contradicting: 1 });
      await expect(service.set('s1', 'sales-without-tax', true, 'u')).rejects.toMatchObject({ statusCode: 409, code: 'ROLLOUT_NOT_READY', details: { refundsChecked: 3, refundsContradicting: 1 } });
      expect(repository.set).not.toHaveBeenCalled();
      expect(refundCheck).toHaveBeenCalledWith('s1', new Date('2026-01-01T00:00:00Z'));
    });

    it.each([4, 0])('is allowed when %i refunds were checked and none disagrees', async (checked) => {
      const { service } = ready([discounts], { orders: 1000, unread: 0 }, { checked, contradicting: 0 });
      expect(await service.set('s1', 'sales-without-tax', true, 'u')).toMatchObject({ details: { refundsChecked: checked, refundsContradicting: 0 } });
    });

    it('does not let the discount rule come on under it either: that would start it without a count', async () => {
      const { service, repository } = ready([{ key: 'sales-without-tax', enabled: true }]);
      await expect(service.set('s1', 'order-discount-net', true, 'u')).rejects.toMatchObject({ code: 'ROLLOUT_IN_USE' });
      expect(repository.set).not.toHaveBeenCalled();
    });

    it('keeps the discount rule on while it is on, and can itself always be switched off', async () => {
      const { service, repository, ordersWithUnreadTax } = ready([discounts, { key: 'sales-without-tax', enabled: true }]);
      await expect(service.set('s1', 'order-discount-net', false, 'u')).rejects.toMatchObject({ statusCode: 409, code: 'ROLLOUT_IN_USE' });
      expect(repository.set).not.toHaveBeenCalled();
      await service.set('s1', 'sales-without-tax', false, 'u');
      expect(repository.set).toHaveBeenCalledWith('s1', 'sales-without-tax', false, 'u');
      expect(ordersWithUnreadTax).not.toHaveBeenCalled();
    });
  });
});
