import { beforeEach, describe, expect, it, vi } from 'vitest';
const reads = vi.hoisted(() => ({
  read: vi.fn(),
  findings: vi.fn(),
  context: vi.fn(),
  briefs: vi.fn(),
}));
vi.mock('../../../../src/modules/commerce/commerce.service.js', () => ({ commerceService: reads }));
import {
  COMMERCE_MCP_TOOLS as MCP_TOOLS,
  CommerceMcpToolExecutor as McpToolExecutor,
} from '../../../../src/modules/mcp/tools/commerce-mcp-tools.js';
const storeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
beforeEach(() => {
  vi.clearAllMocks();
  reads.read.mockResolvedValue({
    window: {},
    currency: 'EGP',
    readiness: { complete: true },
    methodology: [],
    products: [{ id: 'a' }],
    pairs: [],
    refundCohorts: [],
    variants: [],
  });
});
describe('Shopify-only MCP tools', () => {
  it('publishes only read-only commerce tools with no provider arguments', () => {
    expect(MCP_TOOLS).toHaveLength(10);
    for (const t of MCP_TOOLS) {
      expect(t.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(t.inputSchema).not.toHaveProperty('properties.provider');
    }
    expect(MCP_TOOLS.some((t) => /paid_media|product_ads|delete|campaign/.test(t.name))).toBe(
      false,
    );
  });
  it.each([
    'metrico_get_sales_changes',
    'metrico_get_refunds',
    'metrico_get_discounts',
    'metrico_get_baskets',
  ])('binds %s to the authenticated store and shared evidence', async (name) => {
    const payload = await new McpToolExecutor().call(storeId, name, { days: 28 });
    expect(reads.read).toHaveBeenCalledWith(storeId, 28);
    expect(payload).toMatchObject({ currency: 'EGP', readiness: { complete: true } });
  });
  it('metrico_get_inventory_health returns the inventory forecast, not a second calculation (AHM-201)', async () => {
    const forecast = { list: vi.fn().mockResolvedValue({ items: [{ variantId: 'v1' }], counts: { total: 1 } }) };
    const out = await new McpToolExecutor(forecast as never).call(storeId, 'metrico_get_inventory_health', { days: 28 });
    expect(out).toEqual({ items: [{ variantId: 'v1' }], counts: { total: 1 } });
    expect(forecast.list).toHaveBeenCalledWith(storeId, { limit: 25 });
    expect(reads.read).not.toHaveBeenCalled();
    expect(MCP_TOOLS.find((t) => t.name === 'metrico_get_inventory_health')!.description).toMatch(/metrico_get_inventory view=forecast/);
  });
  it('returns lifecycle-decorated findings through the same commerce service', async () => {
    reads.findings.mockResolvedValue({ findings: [{ state: 'REVIEWED' }] });
    expect(await new McpToolExecutor().call(storeId, 'metrico_get_commerce_findings', {})).toEqual({
      findings: [{ state: 'REVIEWED' }],
    });
    expect(reads.findings).toHaveBeenCalledWith(storeId, 7);
  });
  it('rejects retired tools and unsupported parameters before a data read', async () => {
    await expect(new McpToolExecutor().call(storeId, 'metrico_get_paid_media', {})).rejects.toThrow(
      'retired',
    );
    await expect(
      new McpToolExecutor().call(storeId, 'metrico_get_commerce_snapshot', { days: 365 }),
    ).rejects.toThrow();
    await expect(
      new McpToolExecutor().call(storeId, 'metrico_get_commerce_snapshot', { storeId: 'other' }),
    ).rejects.toThrow();
    expect(reads.read).not.toHaveBeenCalled();
  });
});
