import { describe, expect, it, vi } from 'vitest';

import { CREATIVES_MCP_TOOLS, CreativesMcpToolExecutor, creativesMcpToolExecutor } from '../../../src/modules/mcp/tools/creatives-mcp-tools.js';
import { MCP_TOOLS, McpToolExecutor } from '../../../src/modules/mcp/tools/mcp-tools.js';

const storeId = '11111111-1111-4111-8111-111111111111';

describe('Top creatives MCP tool (AHM-190)', () => {
  it('is registered once and read-only, and says every item has a ranking basis', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of CREATIVES_MCP_TOOLS) {
      expect(names).toContain(tool.name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.description).toMatch(/ranking basis/);
      expect(tool.description).toMatch(/never edits ads/);
    }
  });

  it('reads with the same parsed query as the route', async () => {
    const creatives = { topCreatives: vi.fn().mockResolvedValue({ items: [] }) };
    await new CreativesMcpToolExecutor(creatives as never).call(storeId, 'stride_get_top_creatives', { provider: 'META', limit: 3 });
    expect(creatives.topCreatives).toHaveBeenCalledWith(storeId, { weeksAgo: 0, provider: 'META', limit: 3 });
    await new CreativesMcpToolExecutor(creatives as never).call(storeId, 'stride_get_top_creatives', {});
    expect(creatives.topCreatives).toHaveBeenLastCalledWith(storeId, { weeksAgo: 0, limit: 10 });
  });

  it('rejects bad input', async () => {
    const exec = new CreativesMcpToolExecutor({ topCreatives: vi.fn() } as never);
    for (const bad of [{ limit: 0 }, { limit: 99 }, { provider: 'X' }, { weeksAgo: 20 }, { surprise: 1 }]) await expect(exec.call(storeId, 'stride_get_top_creatives', bad)).rejects.toThrow();
  });

  it('is dispatched by the main executor', async () => {
    const call = vi.spyOn(creativesMcpToolExecutor, 'call').mockResolvedValue({ ok: true } as never);
    expect(await new McpToolExecutor({} as never).call(storeId, 'stride_get_top_creatives', {})).toEqual({ ok: true });
    call.mockRestore();
  });
});
