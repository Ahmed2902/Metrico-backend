import { describe, expect, it, vi } from 'vitest';
import { requireMcpToolEntitlement } from '../../../src/modules/mcp/mcp-entitlement.middleware.js';
import { MCP_TOOLS } from '../../../src/modules/mcp/mcp-tools.js';
describe('Shopify-only MCP entitlement boundary', () => {
  it('does not require an advertising selection for commerce tools', async () => {
    const next = vi.fn();
    await requireMcpToolEntitlement(
      { body: { method: 'tools/call', params: { name: 'stride_get_snapshot' } } } as never,
      {} as never,
      next,
    );
    expect(next).toHaveBeenCalledWith();
  });
  it('does not publish the former paid-media, product-ad or provider search tools', () => {
    expect(
      MCP_TOOLS.some((t) =>
        ['stride_get_paid_media', 'stride_get_product_ads', 'stride_search'].includes(t.name),
      ),
    ).toBe(false);
  });
});
