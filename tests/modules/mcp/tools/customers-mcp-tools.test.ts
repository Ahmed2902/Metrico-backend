import { describe, expect, it, vi } from 'vitest';

import { CUSTOMERS_MCP_TOOLS, CustomersMcpToolExecutor, customersMcpToolExecutor } from '../../../../src/modules/mcp/tools/customers-mcp-tools.js';
import { MCP_TOOLS, McpToolExecutor } from '../../../../src/modules/mcp/tools/mcp-tools.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const read = {
  contractVersion: 1,
  range: { from: '2026-03-01', to: '2026-03-30', timezone: 'Africa/Cairo' },
  currency: 'EGP',
  identity: { state: 'CAPTURED', orders: 10, ordersWithCustomer: 10, guestOrders: 0, customersSeen: 6 },
  basis: {},
  courier: { connected: false, mode: 'NO_COURIER', note: '' },
  period: { orders: 10, repeatRate: 0.5, netRevenue: { total: { amount: null, knownAmount: 900, state: 'PARTIAL' } } },
  previous: null,
  cohorts: { maxMonths: 12, firstCohort: '2025-03', items: [{ cohort: '2026-01', customers: 3, months: [] }], customersLeftOut: 1 },
  breakdowns: { channel: { groups: [{ key: 'meta', customers: 3 }], otherGroups: 0 }, firstProduct: { groups: [{ key: 'p1', customers: 2 }], otherGroups: 1 } },
  dataQuality: [],
};
const service = () => ({ read: vi.fn().mockResolvedValue(read) });

describe('Customers MCP tool (AHM-188)', () => {
  it('is registered once and read-only', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of CUSTOMERS_MCP_TOOLS) {
      expect(names).toContain(tool.name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
  });

  it('reads with the same query the REST route parses, and returns the service numbers unchanged', async () => {
    const s = service();
    const out = (await new CustomersMcpToolExecutor(s as never).call(storeId, 'metrico_get_customers', { days: 14 })) as any;
    expect(s.read).toHaveBeenCalledWith(storeId, expect.objectContaining({ days: 14, compare: true }));
    expect(out.period).toBe(read.period);
    // A partial sum stays null with a state; it is not turned into 0.
    expect(out.period.netRevenue.total).toMatchObject({ amount: null, state: 'PARTIAL', knownAmount: 900 });
  });

  it('returns cohorts or one breakdown on request, with the shared context', async () => {
    const s = service();
    const exec = new CustomersMcpToolExecutor(s as never);
    const cohorts = (await exec.call(storeId, 'metrico_get_customers', { view: 'cohorts' })) as any;
    expect(cohorts.cohorts).toBe(read.cohorts);
    expect(cohorts).toMatchObject({ currency: 'EGP', courier: { mode: 'NO_COURIER' }, identity: { state: 'CAPTURED' } });
    const breakdown = (await exec.call(storeId, 'metrico_get_customers', { view: 'breakdown', breakdown: 'firstProduct', compare: false })) as any;
    expect(breakdown).toMatchObject({ breakdown: 'firstProduct', groups: read.breakdowns.firstProduct });
    expect(s.read).toHaveBeenLastCalledWith(storeId, expect.objectContaining({ compare: false }));
  });

  it('rejects bad input', async () => {
    const exec = new CustomersMcpToolExecutor(service() as never);
    await expect(exec.call(storeId, 'metrico_get_customers', { view: 'breakdown' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_customers', { from: '2026-03-01' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_customers', { days: 0 })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_customers', { surprise: true })).rejects.toThrow();
  });

  it('never returns a customer key, name, email or phone', async () => {
    const out = JSON.stringify(await new CustomersMcpToolExecutor(service() as never).call(storeId, 'metrico_get_customers', {}));
    expect(out).not.toMatch(/customerKey|email|phone/i);
  });

  it('is the same read the stride_get_commerce customers view returns', async () => {
    const call = vi.spyOn(customersMcpToolExecutor, 'call').mockResolvedValue({ same: true } as never);
    const out = await new McpToolExecutor({} as never).call(storeId, 'stride_get_commerce', { surface: 'customers', days: 30 });
    expect(call).toHaveBeenCalledWith(storeId, 'metrico_get_customers', { view: 'overview', days: 30 });
    expect(out).toEqual({ same: true });
    call.mockRestore();
  });
});
