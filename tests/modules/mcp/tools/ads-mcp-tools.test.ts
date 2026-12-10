import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../../src/errors/app-error.js';
import { ADS_MCP_TOOLS, AdsMcpToolExecutor, adsMcpToolExecutor } from '../../../../src/modules/mcp/tools/ads-mcp-tools.js';
import { MCP_TOOLS, McpToolExecutor } from '../../../../src/modules/mcp/tools/mcp-tools.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const service = () => ({
  overview: vi.fn().mockResolvedValue({ view: 'overview' }),
  regions: vi.fn().mockResolvedValue({ view: 'regions' }),
  entityList: vi.fn().mockResolvedValue({ view: 'list' }),
  trend: vi.fn().mockResolvedValue({ view: 'trend' }),
});

describe('Ads MCP tool (AHM-194)', () => {
  it('is registered once, read-only, and mentions the Google Ads Beta label', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of ADS_MCP_TOOLS) {
      expect(names).toContain(tool.name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.description).toContain('Google Ads (Beta)');
    }
  });

  it('returns the service result unchanged for each view, using the same query schemas as REST', async () => {
    const s = service();
    const billing = { requireEntitlement: vi.fn().mockResolvedValue({}) };
    const exec = new AdsMcpToolExecutor(s as never, billing as never);
    expect(await exec.call(storeId, 'metrico_get_ads', { view: 'overview', days: 14 })).toEqual({ view: 'overview' });
    expect(s.overview).toHaveBeenCalledWith(storeId, expect.objectContaining({ days: 14 }));
    expect(await exec.call(storeId, 'metrico_get_ads', { view: 'regions', from: '2026-03-01', to: '2026-03-10' })).toEqual({ view: 'regions' });
    expect(s.regions).toHaveBeenCalledWith(storeId, expect.objectContaining({ from: '2026-03-01', to: '2026-03-10' }));
    await exec.call(storeId, 'metrico_get_ads', { view: 'campaigns', provider: 'GOOGLE_ADS', limit: 5 });
    expect(s.entityList).toHaveBeenLastCalledWith(storeId, 'CAMPAIGN', expect.objectContaining({ provider: 'GOOGLE_ADS', limit: 5, page: 1 }), undefined);
    await exec.call(storeId, 'metrico_get_ads', { view: 'ads', id });
    expect(s.entityList).toHaveBeenLastCalledWith(storeId, 'AD', expect.objectContaining({ provider: 'ALL' }), id);
    // Only the ad-level view asks for the Pro entitlement.
    expect(billing.requireEntitlement).toHaveBeenCalledTimes(1);
    expect(billing.requireEntitlement).toHaveBeenCalledWith(storeId, 'PRODUCT_ADS');
  });

  it('keeps ad-level reads for Pro but leaves every other view open', async () => {
    const s = service();
    const refuse = vi.fn().mockRejectedValue(new AppError('Pro only', 403, 'PLAN_UPGRADE_REQUIRED'));
    const exec = new AdsMcpToolExecutor(s as never, { requireEntitlement: refuse } as never);
    await expect(exec.call(storeId, 'metrico_get_ads', { view: 'ads' })).rejects.toMatchObject({ code: 'PLAN_UPGRADE_REQUIRED' });
    expect(s.entityList).not.toHaveBeenCalled();
    for (const view of ['overview', 'campaigns', 'groups', 'trend', 'regions'] as const) {
      await expect(exec.call(storeId, 'metrico_get_ads', { view })).resolves.toBeDefined();
    }
    expect(refuse).toHaveBeenCalledTimes(1);
  });

  it('reads ad groups and the daily trend with the same schemas as REST (AHM-243)', async () => {
    const s = service();
    const exec = new AdsMcpToolExecutor(s as never);
    await exec.call(storeId, 'metrico_get_ads', { view: 'groups', provider: 'GOOGLE_ADS' });
    expect(s.entityList).toHaveBeenLastCalledWith(storeId, 'GROUP', expect.objectContaining({ provider: 'GOOGLE_ADS' }), undefined);
    expect(await exec.call(storeId, 'metrico_get_ads', { view: 'trend', days: 7, provider: 'GOOGLE_ADS' })).toEqual({ view: 'trend' });
    expect(s.trend).toHaveBeenCalledWith(storeId, expect.objectContaining({ days: 7, provider: 'GOOGLE_ADS' }));
    await expect(exec.call(storeId, 'metrico_get_ads', { view: 'trend', from: '2026-03-01' })).rejects.toThrow();
    expect(ADS_MCP_TOOLS[0]!.description).toMatch(/asset groups/);
  });

  it('rejects bad input', async () => {
    const exec = new AdsMcpToolExecutor(service() as never);
    await expect(exec.call(storeId, 'metrico_get_ads', {})).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_ads', { view: 'overview', from: '2026-03-01' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_ads', { view: 'overview', days: 0 })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_ads', { view: 'ads', id: 'not-a-uuid' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_ads', { view: 'overview', surprise: 1 })).rejects.toThrow();
    await expect(exec.call(storeId, 'stride_other', { view: 'overview' })).rejects.toThrow();
  });

  it('is dispatched by the main tool executor', async () => {
    const call = vi.spyOn(adsMcpToolExecutor, 'call').mockResolvedValue({ same: true } as never);
    const out = await new McpToolExecutor({} as never).call(storeId, 'metrico_get_ads', { view: 'overview' });
    expect(call).toHaveBeenCalledWith(storeId, 'metrico_get_ads', { view: 'overview' });
    expect(out).toEqual({ same: true });
    call.mockRestore();
  });
});
