import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { OperatingCostService } from '../../../src/modules/costs/operating-cost.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const at = (iso: string) => new Date(`${iso}T12:00:00.000Z`);

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({
    data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Ops', myshopifyDomain: `ops-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' },
  });
  storeIds.push(store.id);
  return store.id;
}
afterEach(async () => {
  for (const storeId of storeIds.splice(0)) {
    await prisma.fixedCost.deleteMany({ where: { storeId } });
    await prisma.oneOffExpense.deleteMany({ where: { storeId } });
    await prisma.store.delete({ where: { id: storeId } });
  }
});

describeDatabase('fixed costs and one-off expenses with a real database (AHM-182)', () => {
  // FX is stubbed: only USD->EGP has a rate; EUR has none.
  const converter = async (amount: number, from: string, to: string) =>
    from === 'USD' && to === 'EGP' ? { amount: amount * 50, rate: '50', rateDate: '2026-03-31', quality: 'FRESH' } : { unavailable: 'NO_RATE' };
  const service = (now = '2026-03-31') => new OperatingCostService(undefined, () => at(now), converter);

  it('ending a fixed cost does not change earlier months, and the history is kept', async () => {
    const storeId = await setup();
    const rent = await service().createFixed(storeId, null, { name: 'Rent', category: 'OPERATIONS', amount: 9300, startMonth: '2026-01' });
    await service().endFixed(storeId, rent.costKey, '2026-02');
    const jan = await service().operating(storeId, { from: '2026-01-01', to: '2026-01-31', days: 31 });
    expect(jan.totals.fixed).toBe(9300);
    const feb = await service().operating(storeId, { from: '2026-02-01', to: '2026-02-28', days: 28 });
    expect(feb.totals.fixed).toBe(9300);
    const mar = await service().operating(storeId, { from: '2026-03-01', to: '2026-03-31', days: 31 });
    expect(mar.totals.fixed).toBe(0);
    expect(await service().fixedHistory(storeId, rent.costKey)).toHaveLength(1);
    await expect(service().endFixed(storeId, rent.costKey, '2026-02')).rejects.toMatchObject({ code: 'FIXED_COST_ALREADY_ENDED' });
  });

  it('a change applies from its month on and earlier months keep the old amount', async () => {
    const storeId = await setup();
    const c = await service().createFixed(storeId, null, { name: 'Agency', category: 'MARKETING', amount: 3000, startMonth: '2026-01' });
    await service().changeFixed(storeId, null, c.costKey, { fromMonth: '2026-03', amount: 6200 });
    const jan = await service().operating(storeId, { from: '2026-01-01', to: '2026-01-31', days: 31 });
    const mar = await service().operating(storeId, { from: '2026-03-01', to: '2026-03-31', days: 31 });
    expect(jan.totals.fixed).toBe(3000);
    expect(mar.totals.fixed).toBe(6200);
    const history = await service().fixedHistory(storeId, c.costKey);
    expect(history.map((h) => [h.version, h.startMonth, h.endMonth, h.amount])).toEqual([
      [1, '2026-01', '2026-02', 3000],
      [2, '2026-03', null, 6200],
    ]);
    await expect(service().changeFixed(storeId, null, c.costKey, { fromMonth: '2026-03', amount: 1 })).rejects.toMatchObject({ code: 'FIXED_COST_VERSION_ORDER' });
  });

  it('adds fixed costs and one-offs, in a whole-month range that sums exactly', async () => {
    const storeId = await setup();
    await service().createFixed(storeId, null, { name: 'Salaries', category: 'OPERATIONS', amount: 25000.01, startMonth: '2026-03' });
    await service().createOneOff(storeId, null, { name: 'Photoshoot', category: 'MARKETING', amount: 1500.5, expenseDate: '2026-03-15' });
    const r = await service().operating(storeId, { from: '2026-03-01', to: '2026-03-31', days: 31 });
    expect(r.totals).toEqual({ fixed: 25000.01, oneOff: 1500.5, total: 26500.51 });
    expect(r.days.find((d) => d.date === '2026-03-15')!.oneOff).toBe(1500.5);
    expect(r.complete).toBe(true);
  });

  it('converts another currency with the FX rate and labels it; a missing rate is flagged, not converted', async () => {
    const storeId = await setup();
    await service().createFixed(storeId, null, { name: 'SaaS app', category: 'OPERATIONS', amount: 100, currencyCode: 'USD', startMonth: '2026-03' });
    await service().createFixed(storeId, null, { name: 'EU tool', category: 'OPERATIONS', amount: 40, currencyCode: 'EUR', startMonth: '2026-03' });
    const r = await service().operating(storeId, { from: '2026-03-01', to: '2026-03-31', days: 31 });
    expect(r.totals.fixed).toBe(5000);
    expect(r.complete).toBe(false);
    expect(r.unavailable).toEqual([expect.objectContaining({ name: 'EU tool', reason: 'NO_FX_RATE:EUR->EGP' })]);
    expect(r.converted).toEqual([expect.objectContaining({ name: 'SaaS app', from: 'USD', rate: '50', quality: 'FRESH' })]);
  });

  it('removing a one-off keeps it as history and drops it from totals', async () => {
    const storeId = await setup();
    const e = await service().createOneOff(storeId, 'user-1', { name: 'Fine', category: 'OTHER', amount: 200, expenseDate: '2026-03-10' });
    expect((await service().operating(storeId, { from: '2026-03-01', to: '2026-03-31', days: 31 })).totals.oneOff).toBe(200);
    await service().voidOneOff(storeId, 'user-1', e.id);
    expect((await service().operating(storeId, { from: '2026-03-01', to: '2026-03-31', days: 31 })).totals.oneOff).toBe(0);
    expect((await service().listOneOffs(storeId, { from: '2026-03-01', to: '2026-03-31', days: 31 }, true)).expenses).toHaveLength(1);
    await expect(service().voidOneOff(storeId, null, e.id)).rejects.toMatchObject({ code: 'EXPENSE_ALREADY_VOIDED' });
  });

  it('keeps one store from reaching another store rows', async () => {
    const a = await setup();
    const b = await setup();
    const c = await service().createFixed(a, null, { name: 'Rent', category: 'OPERATIONS', amount: 1, startMonth: '2026-03' });
    const e = await service().createOneOff(a, null, { name: 'x', category: 'OTHER', amount: 1, expenseDate: '2026-03-01' });
    await expect(service().fixedHistory(b, c.costKey)).rejects.toMatchObject({ code: 'FIXED_COST_NOT_FOUND' });
    await expect(service().voidOneOff(b, null, e.id)).rejects.toMatchObject({ code: 'EXPENSE_NOT_FOUND' });
    expect((await service().operating(b, { from: '2026-03-01', to: '2026-03-31', days: 31 })).totals.total).toBe(0);
  });
});
