import { describe, expect, it, vi } from 'vitest';

import { DELIVERY_HEALTH_MCP_TOOLS, DeliveryHealthMcpToolExecutor, deliveryHealthMcpToolExecutor } from '../../../../src/modules/mcp/tools/delivery-health-mcp-tools.js';
import { MCP_TOOLS, McpToolExecutor } from '../../../../src/modules/mcp/tools/mcp-tools.js';

const storeId = '11111111-1111-4111-8111-111111111111';

describe('Event delivery MCP tool (AHM-235)', () => {
  it('is registered once and read-only, and says delivery is not attribution', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of DELIVERY_HEALTH_MCP_TOOLS) {
      expect(names).toContain(tool.name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.description).toContain('Google Ads (Beta)');
      expect(tool.description).toMatch(/not attribution/i);
    }
  });

  it('returns the service read unchanged and passes the same query shape the REST route uses', async () => {
    const read = vi.fn().mockResolvedValue({ same: true });
    const exec = new DeliveryHealthMcpToolExecutor({ read } as never);
    expect(await exec.call(storeId, 'metrico_get_event_delivery', {})).toEqual({ same: true });
    expect(read).toHaveBeenLastCalledWith(storeId, {});
    await exec.call(storeId, 'metrico_get_event_delivery', { days: 14, provider: 'META', compare: false });
    expect(read).toHaveBeenLastCalledWith(storeId, { days: 14, provider: 'META', compare: 'false' });
    await exec.call(storeId, 'metrico_get_event_delivery', { from: '2026-03-01', to: '2026-03-07' });
    expect(read).toHaveBeenLastCalledWith(storeId, { from: '2026-03-01', to: '2026-03-07' });
  });

  it('rejects bad input', async () => {
    const exec = new DeliveryHealthMcpToolExecutor({ read: vi.fn() } as never);
    await expect(exec.call(storeId, 'metrico_get_event_delivery', { days: 0 })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_event_delivery', { provider: 'BING' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_event_delivery', { surprise: 1 })).rejects.toThrow();
    await expect(exec.call(storeId, 'stride_other', {})).rejects.toThrow();
  });

  it('is dispatched by the main tool executor', async () => {
    const call = vi.spyOn(deliveryHealthMcpToolExecutor, 'call').mockResolvedValue({ same: true } as never);
    expect(await new McpToolExecutor({} as never).call(storeId, 'metrico_get_event_delivery', { days: 7 })).toEqual({ same: true });
    expect(call).toHaveBeenCalledWith(storeId, 'metrico_get_event_delivery', { days: 7 });
    call.mockRestore();
  });
});
