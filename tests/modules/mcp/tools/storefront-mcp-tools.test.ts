import { describe, expect, it, vi } from 'vitest';

import { MCP_TOOLS, McpToolExecutor } from '../../../../src/modules/mcp/tools/mcp-tools.js';
import { STOREFRONT_MCP_TOOLS, StorefrontMcpToolExecutor, storefrontMcpToolExecutor } from '../../../../src/modules/mcp/tools/storefront-mcp-tools.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
const fake = () => ({ funnel: vi.fn().mockResolvedValue({ v: 'funnel' }), sessions: vi.fn().mockResolvedValue({ v: 'sessions' }), session: vi.fn().mockResolvedValue({ v: 'session' }), attribution: vi.fn().mockResolvedValue({ v: 'attribution' }) });

describe('Storefront MCP tool (AHM-236)', () => {
  it('is registered once and read-only, and says Google Ads is Beta and no personal data is returned', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of STOREFRONT_MCP_TOOLS) {
      expect(names).toContain(tool.name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.description).toContain('Google Ads (Beta)');
      expect(tool.description).toMatch(/no personal data/i);
    }
  });

  it('routes each view to the same service read as the REST route, with booleans as the REST query strings', async () => {
    const f = fake();
    const exec = new StorefrontMcpToolExecutor(f as never);
    expect(await exec.call(storeId, 'metrico_get_tracking', { view: 'funnel', days: 14 })).toEqual({ v: 'funnel' });
    expect(f.funnel).toHaveBeenLastCalledWith(storeId, { days: 14 });
    expect(await exec.call(storeId, 'metrico_get_tracking', { view: 'sessions', purchased: false, channel: 'EMAIL' })).toEqual({ v: 'sessions' });
    expect(f.sessions).toHaveBeenLastCalledWith(storeId, { purchased: 'false', channel: 'EMAIL' });
    expect(await exec.call(storeId, 'metrico_get_tracking', { view: 'attribution', pathLimit: 5 })).toEqual({ v: 'attribution' });
    expect(f.attribution).toHaveBeenLastCalledWith(storeId, { pathLimit: 5 });
    expect(await exec.call(storeId, 'metrico_get_tracking', { view: 'session', id: sessionId })).toEqual({ v: 'session' });
    expect(f.session).toHaveBeenLastCalledWith(storeId, sessionId);
  });

  it('rejects bad input', async () => {
    const exec = new StorefrontMcpToolExecutor(fake() as never);
    await expect(exec.call(storeId, 'metrico_get_tracking', {})).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_tracking', { view: 'session' })).rejects.toThrow(/id is required/);
    await expect(exec.call(storeId, 'metrico_get_tracking', { view: 'session', id: 'nope' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_tracking', { view: 'funnel', days: 0 })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_tracking', { view: 'funnel', surprise: 1 })).rejects.toThrow();
    await expect(exec.call(storeId, 'stride_other', { view: 'funnel' })).rejects.toThrow();
  });

  it('is dispatched by the main tool executor', async () => {
    const call = vi.spyOn(storefrontMcpToolExecutor, 'call').mockResolvedValue({ same: true } as never);
    expect(await new McpToolExecutor({} as never).call(storeId, 'metrico_get_tracking', { view: 'funnel' })).toEqual({ same: true });
    expect(call).toHaveBeenCalledWith(storeId, 'metrico_get_tracking', { view: 'funnel' });
    call.mockRestore();
  });
});
