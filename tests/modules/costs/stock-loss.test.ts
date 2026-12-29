import { describe, expect, it, vi } from 'vitest';

import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';
import { stockLossCreateSchema } from '../../../src/modules/costs/stock-loss.schema.js';
import { StockLossService } from '../../../src/modules/costs/stock-loss.service.js';

const V = '11111111-1111-4111-8111-111111111111';
const NOW = () => new Date('2026-03-10T10:00:00Z');
const row = (over: object = {}) => ({ id: 'l1', date: '2026-03-05', variantId: V, productId: 'p', title: 'Shirt', units: 2, reason: 'DAMAGED' as const, unitCost: 100, costTyped: false, currencyCode: 'EGP', notes: null, createdAt: NOW(), voidedAt: null, ...over });

function setup(rows = [row()], unitCost: number | null = 120) {
  const repository = {
    storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }),
    variant: async (_s: string, id: string) => (id === V ? { id, productId: 'p' } : null),
    between: vi.fn(async (_s: string, from: string, to: string) => rows.filter((r) => r.date >= from && r.date <= to)),
    find: async (_s: string, id: string) => rows.find((r) => r.id === id) ?? null,
    findByRequest: async () => null,
    create: vi.fn(async (_s: string, _u: string | null, input: object) => row(input)),
    remove: vi.fn(async () => undefined),
  };
  const unitCostsAt = vi.fn(async () => new Map([[V, { unitCost }]]));
  return { repository, unitCostsAt, service: new StockLossService(repository as never, { unitCostsAt } as never, NOW) };
}
const input = (over: object = {}) => ({ date: '2026-03-05', variantId: V, units: 2, reason: 'DAMAGED' as const, ...over });

describe('lost or damaged stock', () => {
  it('costs what one piece cost at the end of that day, times the pieces', async () => {
    const t = setup();
    expect(await t.service.list('s', { from: '2026-03-01', to: '2026-03-31', days: 30 })).toMatchObject({ total: 240, units: 2, currency: 'EGP', losses: [{ id: 'l1', unitCost: 120, amount: 240 }] });
    // Cairo is two hours ahead, so its 5 March ends just before 22:00.
    expect(t.unitCostsAt).toHaveBeenCalledWith('s', [{ variantId: V, productId: 'p' }], new Date('2026-03-05T21:59:59.999Z'));
  });

  it('keeps the cost the merchant typed, and the first one when the product cost is gone', async () => {
    const typed = setup([row({ costTyped: true, unitCost: 0 })]);
    expect((await typed.service.list('s', { days: 30 })).total).toBe(0);
    expect(typed.unitCostsAt).not.toHaveBeenCalled();
    expect((await setup([row()], null).service.list('s', { days: 30 })).total).toBe(200);
  });

  it('asks for the cost when it is not known, and never writes 0', async () => {
    const t = setup([], null);
    await expect(t.service.create('s', 'u', input())).rejects.toMatchObject({ code: 'STOCK_LOSS_NEEDS_COST' });
    expect(t.repository.create).not.toHaveBeenCalled();
    expect(await t.service.create('s', 'u', input({ unitCost: 90 }))).toMatchObject({ unitCost: 90, amount: 180, costTyped: true });
    expect(t.repository.create).toHaveBeenCalledWith('s', 'u', expect.objectContaining({ unitCost: 90, costTyped: true, currencyCode: 'EGP' }));
  });

  it('refuses a day to come, a product of another store and an entry that is gone', async () => {
    const t = setup([row({ voidedAt: NOW() })]);
    await expect(t.service.create('s', 'u', input({ date: '2026-03-11' }))).rejects.toMatchObject({ code: 'STOCK_LOSS_DATE_IN_FUTURE' });
    await expect(t.service.create('s', 'u', input({ variantId: '22222222-2222-4222-8222-222222222222' }))).rejects.toMatchObject({ code: 'VARIANT_NOT_FOUND' });
    await expect(t.service.remove('s', 'u', 'l1')).rejects.toMatchObject({ code: 'STOCK_LOSS_NOT_FOUND' });
  });

  it('checks what comes in', () => {
    for (const bad of [{ units: 0 }, { units: 1.5 }, { unitCost: -1 }, { date: '2026-02-30' }, { reason: 'SOLD' }, { storeId: 'x' }]) expect(stockLossCreateSchema.safeParse(input(bad)).success, JSON.stringify(bad)).toBe(false);
  });

  it('is in the profit, and in no bill and no payment', async () => {
    const none = { enabled: async () => false, charges: async () => null, cash: async () => null, isMoved: async () => false, bills: async () => [] };
    const costs = new OperatingCostService({ storeInfo: async () => ({ currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' }), fixedOverlapping: async () => [], oneOffs: async () => [] } as never, NOW, async () => ({ unavailable: 'NO_RATE' }) as never, none as never, setup().service);
    const march = { from: '2026-03-01', to: '2026-03-31' };
    expect((await costs.operating('s', { ...march, days: 31 })).totals).toMatchObject({ fixed: 0, oneOff: 240 });
    expect(await costs.groups('s', march)).toEqual([expect.objectContaining({ id: 'STOCK_LOSS', name: 'Lost or damaged stock', knownAmount: 240 })]);
    expect(await costs.groupItems('s', march, 'STOCK_LOSS')).toEqual([expect.objectContaining({ id: 'l1', name: '2 × Shirt, damaged', amount: 240 })]);
    expect((await costs.operating('s', { from: '2026-03-06', to: '2026-03-31', days: 26 })).totals.oneOff).toBe(0);
    expect(JSON.stringify(await costs.bills('s', march))).not.toContain('Shirt');
    expect(JSON.stringify(await costs.cashCosts('s', march))).not.toContain('Shirt');
  });
});
