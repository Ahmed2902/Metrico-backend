import { describe, expect, it, vi } from 'vitest';

import { buildMoneyStatement, knownValue, measure, unknownValue, type OrderMoney } from '../../../../src/modules/business-performance/money-statement.js';
import { MCP_LEGACY_COMPATIBILITY_VERSIONS, MCP_MODERN_VERSION, McpProtocolService } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { MONEY_MCP_TOOLS, MoneyMcpToolExecutor } from '../../../../src/modules/mcp/tools/money-mcp-tools.js';
import { MCP_TOOLS } from '../../../../src/modules/mcp/tools/mcp-tools.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const order = (over: Partial<OrderMoney> = {}): OrderMoney => ({
  date: '2026-03-02', grossSales: knownValue(1000), discounts: knownValue(0), refunds: knownValue(0), shippingCharged: knownValue(50), shippingCost: knownValue(50),
  shippingSource: 'SHOPIFY_SHIPPING_CHARGE', cogsUnit: knownValue(400), cogsCustom: measure(), paymentFeesActual: measure(), paymentFeesEstimated: knownValue(20),
  otherCosts: {}, otherCostsUnknown: 0, otherCostsTotal: 0, ...over,
});
const day = { date: '2026-03-02', adSpend: [], fixed: 0, oneOff: 0, returnLoss: 0, returnLossPending: 0, fixedUnavailable: 0, oneOffUnavailable: 0, returnLossUnknown: 0 };
const total = (orders: OrderMoney[]) => buildMoneyStatement({ from: '2026-03-02', to: '2026-03-02', groupBy: 'month', orders, days: [day], noAdChannels: true }).total;
const read = (orders: OrderMoney[]) => ({
  currency: 'EGP',
  range: { from: '2026-03-02', to: '2026-03-02', timezone: 'Africa/Cairo' },
  orders: { total: orders.length, counted: orders.length },
  courier: { connected: false, mode: 'NO_COURIER' },
  basis: {},
  total: total(orders),
  comparison: null,
  dataQuality: [],
});

describe('Money MCP tools', () => {
  it('are registered once, read-only, and listed on every protocol version', async () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of MONEY_MCP_TOOLS) {
      expect(names).toContain(tool.name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    const protocol = new McpProtocolService({ catalog: vi.fn() } as never, { call: vi.fn() } as never);
    const modernMeta = { 'io.modelcontextprotocol/protocolVersion': MCP_MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} };
    const modern = await protocol.handle(storeId, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: modernMeta } }, { protocolVersion: MCP_MODERN_VERSION, method: 'tools/list' });
    expect(JSON.stringify(modern.body)).toContain('metrico_get_money_summary');
    for (const version of MCP_LEGACY_COMPATIBILITY_VERSIONS) {
      const legacy = await protocol.handle(storeId, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { protocolVersion: version });
      for (const tool of MONEY_MCP_TOOLS) expect(JSON.stringify(legacy.body)).toContain(tool.name);
    }
  });

  it('summary returns the statement lines unchanged, with null (not 0) for what is unknown', async () => {
    const orders = [...Array.from({ length: 10 }, () => order()), ...Array.from({ length: 10 }, () => order({ cogsUnit: unknownValue() }))];
    const money = { read: vi.fn().mockResolvedValue(read(orders)) };
    const out = (await new MoneyMcpToolExecutor(money as never, {} as never).call(storeId, 'metrico_get_money_summary', { days: 7 })) as any;
    expect(money.read).toHaveBeenCalledWith(storeId, expect.objectContaining({ days: 7, compare: true }));
    expect(out.total.revenue.netRevenue).toMatchObject({ state: 'KNOWN', amount: 20_000 });
    expect(out.total.costs.cogs).toMatchObject({ state: 'PARTIAL', amount: null, knownAmount: 4000 });
    expect(out.total.netProfit.amount).toBeNull();
  });

  it('cost breakdown gives the share of net revenue only when both are known', async () => {
    const money = { read: vi.fn().mockResolvedValue(read(Array.from({ length: 10 }, () => order()))) };
    const out = (await new MoneyMcpToolExecutor(money as never, {} as never).call(storeId, 'metrico_get_cost_breakdown', { from: '2026-03-02', to: '2026-03-02' })) as any;
    expect(money.read).toHaveBeenCalledWith(storeId, expect.objectContaining({ from: '2026-03-02', to: '2026-03-02', compare: false }));
    expect(out.costs.cogs).toMatchObject({ amount: 4000, shareOfNetRevenue: 0.4 });
    expect(out.costs.paymentFees.estimated.amount).toBe(200);
    const partial = { read: vi.fn().mockResolvedValue(read([order(), order({ cogsUnit: unknownValue() })])) };
    const p = (await new MoneyMcpToolExecutor(partial as never, {} as never).call(storeId, 'metrico_get_cost_breakdown', {})) as any;
    expect(p.costs.cogs.shareOfNetRevenue).toBeNull();
  });

  it('cost coverage reports shares and passes through the unit coverage', async () => {
    const money = { read: vi.fn().mockResolvedValue(read([...Array.from({ length: 3 }, () => order()), order({ cogsUnit: unknownValue() })])) };
    const costs = { coverage: vi.fn().mockResolvedValue({ unitsKnownShare: 0.75 }) };
    const out = (await new MoneyMcpToolExecutor(money as never, costs as never).call(storeId, 'metrico_get_cost_coverage', {})) as any;
    expect(out.lines.cogs).toMatchObject({ state: 'PARTIAL', known: 3, total: 4, share: 0.75 });
    expect(out.productCost).toEqual({ unitsKnownShare: 0.75 });
    expect(out.netProfitState).toBe('PARTIAL');
  });

  it('rejects unknown fields, half a range and out-of-range days', async () => {
    const exec = new MoneyMcpToolExecutor({ read: vi.fn() } as never, { coverage: vi.fn() } as never);
    await expect(exec.call(storeId, 'metrico_get_money_summary', { write: 1 })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_money_summary', { from: '2026-03-01' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_cost_breakdown', { days: 500 })).rejects.toThrow();
  });

  it('courier overcharges passes the window to the fee check and returns its read unchanged (AHM-275)', async () => {
    const read = vi.fn().mockResolvedValue({ state: 'CHECKED', flags: [], totals: { flags: 0 } });
    const exec = new MoneyMcpToolExecutor({ read: vi.fn() } as never, {} as never, {} as never, { read } as never);
    expect(await exec.call(storeId, 'metrico_get_courier_overcharges', {})).toEqual({ state: 'CHECKED', flags: [], totals: { flags: 0 } });
    expect(read).toHaveBeenLastCalledWith(storeId, { days: 30 });
    await exec.call(storeId, 'metrico_get_courier_overcharges', { from: '2026-12-01', to: '2026-12-07' });
    expect(read).toHaveBeenLastCalledWith(storeId, { days: 30, from: '2026-12-01', to: '2026-12-07' });
    await expect(exec.call(storeId, 'metrico_get_courier_overcharges', { from: '2026-12-01' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_courier_overcharges', { surprise: 1 })).rejects.toThrow();
  });
});

describe('Money summary revenue basis (AHM-273)', () => {
  it('passes the basis through and defaults to order placed', async () => {
    const money = { read: vi.fn().mockResolvedValue({ currency: 'EGP', range: {}, orders: {}, courier: {}, basis: {}, total: {}, comparison: null, dataQuality: [], revenueBasis: { applied: 'DELIVERED' } }) };
    const exec = new MoneyMcpToolExecutor(money as never, {} as never);
    const out = (await exec.call('11111111-1111-4111-8111-111111111111', 'metrico_get_money_summary', { basis: 'DELIVERED' })) as any;
    expect(money.read).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ basis: 'DELIVERED' }));
    expect(out.revenueBasis).toEqual({ applied: 'DELIVERED' });
    await exec.call('11111111-1111-4111-8111-111111111111', 'metrico_get_money_summary', {});
    expect(money.read.mock.calls[1]![1]).toMatchObject({ basis: 'ORDER_PLACED' });
    await expect(exec.call('11111111-1111-4111-8111-111111111111', 'metrico_get_money_summary', { basis: 'SOMETHING_ELSE' })).rejects.toThrow();
  });
});
