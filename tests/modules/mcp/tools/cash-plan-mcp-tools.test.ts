import { describe, expect, it, vi } from 'vitest';

import { CashPlanMcpToolExecutor } from '../../../../src/modules/mcp/tools/cash-plan-mcp-tools.js';
import { MONEY_ONLY_TOOLS } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';

const item = (variantId: string, orderBy: string) => ({ variantId, orderBy });
const plan = {
  totals: { suggestedCost: 900 },
  suppliers: [
    { supplierName: 'A', items: [item('a1', '2026-03-10'), item('a2', '2026-03-20')] },
    { supplierName: 'B', items: [item('b1', '2026-03-12')] },
  ],
  notPlanned: [{ variantId: 'n1' }, { variantId: 'n2' }, { variantId: 'n3' }],
};

describe('metrico_get_buying_plan', () => {
  it('passes coverDays on, and keeps the soonest orders and the full totals when cut', async () => {
    const read = vi.fn().mockResolvedValue(plan);
    const result = (await new CashPlanMcpToolExecutor({ read }).call('s1', 'metrico_get_buying_plan', { coverDays: 60, limit: 2 })) as unknown as typeof plan & Record<string, unknown>;
    expect(read).toHaveBeenCalledWith('s1', { coverDays: 60 });
    expect(result.suppliers.map((s) => s.items.map((i) => i.variantId))).toEqual([['a1'], ['b1']]);
    expect(result.totals).toEqual({ suggestedCost: 900 });
    expect(result.shortened).toEqual({ itemsShown: 2, itemsTotal: 3, notPlannedShown: 2, notPlannedTotal: 3 });
  });

  it('answers the whole plan by default, refuses unknown input and is closed to a role that cannot see money', async () => {
    const executor = new CashPlanMcpToolExecutor({ read: vi.fn().mockResolvedValue(plan) });
    expect(await executor.call('s1', 'metrico_get_buying_plan', undefined)).not.toHaveProperty('shortened');
    await expect(executor.call('s1', 'metrico_get_buying_plan', { coverDays: 5 })).rejects.toThrow();
    await expect(executor.call('s1', 'metrico_get_buying_plan', { storeId: 'x' })).rejects.toThrow();
    expect(MONEY_ONLY_TOOLS.has('metrico_get_buying_plan')).toBe(true);
  });
});

describe('metrico_get_cash_forecast', () => {
  it('passes the question on with the same defaults as the screen', async () => {
    const read = vi.fn().mockResolvedValue({ weeks: [] });
    const executor = new CashPlanMcpToolExecutor(undefined, { read }, async () => undefined);
    expect(executor.has('metrico_get_cash_forecast')).toBe(true);
    await executor.call('s1', 'metrico_get_cash_forecast', undefined);
    expect(read).toHaveBeenLastCalledWith('s1', { weeks: 13, includeSuggested: false, adSpendChangePercent: 0 });
    await executor.call('s1', 'metrico_get_cash_forecast', { weeks: 6, includeSuggested: true, adSpendChangePercent: -50 });
    expect(read).toHaveBeenLastCalledWith('s1', { weeks: 6, includeSuggested: true, adSpendChangePercent: -50 });
  });

  it('leaves out the single payments of expenses: one can be a person’s salary', async () => {
    const read = vi.fn().mockResolvedValue({ weeks: [{ from: '2026-03-10', out: { cashOnly: 5 }, expensePayments: [{ name: 'Sara', amount: 5000 }] }] });
    expect(await new CashPlanMcpToolExecutor(undefined, { read }, async () => undefined).call('s1', 'metrico_get_cash_forecast', undefined)).toEqual({ weeks: [{ from: '2026-03-10', out: { cashOnly: 5 } }] });
  });

  it('is refused while the cash forecast is hidden, also when it is called by name', async () => {
    const read = vi.fn();
    const hidden = async () => { throw new Error('hidden'); };
    await expect(new CashPlanMcpToolExecutor(undefined, { read }, hidden).call('s1', 'metrico_get_cash_forecast', undefined)).rejects.toThrow('hidden');
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses unknown input and is closed to a role that cannot see money', async () => {
    const executor = new CashPlanMcpToolExecutor(undefined, { read: vi.fn() }, async () => undefined);
    for (const bad of [{ weeks: 3 }, { adSpendChangePercent: 500 }, { storeId: 'x' }]) await expect(executor.call('s1', 'metrico_get_cash_forecast', bad)).rejects.toThrow();
    expect(MONEY_ONLY_TOOLS.has('metrico_get_cash_forecast')).toBe(true);
  });
});
