import { describe, expect, it, vi } from 'vitest';

import { MONEY_ONLY_TOOLS } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { ExpensesMcpToolExecutor } from '../../../../src/modules/mcp/tools/expenses-mcp-tools.js';

describe('metrico_get_expenses', () => {
  it('answers the month read, the current month by default', async () => {
    const service = { requireEnabled: vi.fn().mockResolvedValue(undefined), month: vi.fn().mockResolvedValue({ month: '2026-03' }) };
    const executor = new ExpensesMcpToolExecutor(service);
    expect(await executor.call('s1', 'metrico_get_expenses', undefined)).toEqual({ month: '2026-03' });
    expect(service.month).toHaveBeenLastCalledWith('s1', undefined);
    await executor.call('s1', 'metrico_get_expenses', { month: '2026-01' });
    expect(service.month).toHaveBeenLastCalledWith('s1', '2026-01');
    for (const bad of [{ month: '2026-13' }, { storeId: 'x' }]) await expect(executor.call('s1', 'metrico_get_expenses', bad)).rejects.toThrow();
  });
  it('is closed while expenses are off and to a role that cannot see money', async () => {
    const month = vi.fn();
    const executor = new ExpensesMcpToolExecutor({ requireEnabled: vi.fn().mockRejectedValue(new Error('off')), month });
    await expect(executor.call('s1', 'metrico_get_expenses', {})).rejects.toThrow('off');
    expect(month).not.toHaveBeenCalled();
    expect(MONEY_ONLY_TOOLS.has('metrico_get_expenses')).toBe(true);
  });
});
