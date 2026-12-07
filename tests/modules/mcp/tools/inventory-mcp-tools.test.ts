import { describe, expect, it, vi } from 'vitest';

import { INVENTORY_MCP_TOOLS, InventoryMcpToolExecutor, inventoryMcpToolExecutor } from '../../../../src/modules/mcp/tools/inventory-mcp-tools.js';
import { MCP_TOOLS, McpToolExecutor } from '../../../../src/modules/mcp/tools/mcp-tools.js';

const storeId = '11111111-1111-4111-8111-111111111111';
const variantId = '22222222-2222-4222-8222-222222222222';
const demandFake = () => ({ list: vi.fn().mockResolvedValue({ v: 'demand-list' }), detail: vi.fn().mockResolvedValue({ v: 'demand-detail' }) });
const fake = () => ({ list: vi.fn().mockResolvedValue({ v: 'list' }), detail: vi.fn().mockResolvedValue({ v: 'detail' }), locations: vi.fn().mockResolvedValue({ v: 'locations' }) });

describe('Inventory MCP tool (AHM-196)', () => {
  it('is registered once and read-only, and says untracked stock is Unknown', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of INVENTORY_MCP_TOOLS) {
      expect(names).toContain(tool.name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.description).toMatch(/Unknown, never 0/);
      expect(tool.description).toMatch(/never changes stock/);
    }
  });

  it('routes to the same reads as REST, with the same schemas', async () => {
    const f = fake();
    const exec = new InventoryMcpToolExecutor(f as never);
    expect(await exec.call(storeId, 'metrico_get_inventory', { limit: 5, sort: 'available_asc' })).toEqual({ v: 'list' });
    expect(f.list).toHaveBeenLastCalledWith(storeId, expect.objectContaining({ limit: 5, sort: 'available_asc', page: 1 }));
    expect(await exec.call(storeId, 'metrico_get_inventory', { variantId, days: 14 })).toEqual({ v: 'detail' });
    expect(f.detail).toHaveBeenLastCalledWith(storeId, variantId, { days: 14 });
    expect(await exec.call(storeId, 'metrico_get_inventory', { view: 'locations' })).toEqual({ v: 'locations' });
  });

  it('reads demand and velocity with the same schema as REST, and one variant with its daily series', async () => {
    const d = demandFake();
    const exec = new InventoryMcpToolExecutor(fake() as never, d as never);
    expect(await exec.call(storeId, 'metrico_get_inventory', { view: 'demand', sort: 'units90_desc', includeNoDemand: true, limit: 5 })).toEqual({ v: 'demand-list' });
    expect(d.list).toHaveBeenLastCalledWith(storeId, { sort: 'units90_desc', limit: 5, includeNoDemand: 'true' });
    expect(await exec.call(storeId, 'metrico_get_inventory', { view: 'demand', variantId })).toEqual({ v: 'demand-detail' });
    expect(d.detail).toHaveBeenLastCalledWith(storeId, variantId);
    await expect(exec.call(storeId, 'metrico_get_inventory', { view: 'demand', sort: 'available_asc' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_inventory', { view: 'demand', limit: 101 })).rejects.toThrow();
    expect(INVENTORY_MCP_TOOLS[0]!.description).toMatch(/out-of-stock days left out/);
  });

  it('reads planning settings, or what applies to one variant (AHM-198)', async () => {
    const planning = { settings: vi.fn().mockResolvedValue({ v: 'settings' }), resolve: vi.fn().mockResolvedValue({ v: 'resolved' }) };
    const exec = new InventoryMcpToolExecutor(fake() as never, demandFake() as never, planning as never);
    expect(await exec.call(storeId, 'metrico_get_inventory', { view: 'planning' })).toEqual({ v: 'settings' });
    expect(planning.settings).toHaveBeenCalledWith(storeId);
    expect(await exec.call(storeId, 'metrico_get_inventory', { view: 'planning', variantId })).toEqual({ v: 'resolved' });
    expect(planning.resolve).toHaveBeenCalledWith(storeId, variantId);
    expect(INVENTORY_MCP_TOOLS[0]!.description).toMatch(/lead time/);
  });

  it('reads the forecast with the same schema as REST, and one variant with its trend (AHM-199)', async () => {
    const forecast = { list: vi.fn().mockResolvedValue({ v: 'forecast-list' }), detail: vi.fn().mockResolvedValue({ v: 'forecast-detail' }) };
    const exec = new InventoryMcpToolExecutor(fake() as never, demandFake() as never, undefined, forecast as never);
    expect(await exec.call(storeId, 'metrico_get_inventory', { view: 'forecast', status: 'REORDER_NOW', sort: 'days_of_cover_asc', includeNoDemand: true, limit: 5 })).toEqual({ v: 'forecast-list' });
    expect(forecast.list).toHaveBeenLastCalledWith(storeId, { status: 'REORDER_NOW', sort: 'days_of_cover_asc', limit: 5, includeNoDemand: 'true' });
    expect(await exec.call(storeId, 'metrico_get_inventory', { view: 'forecast', variantId })).toEqual({ v: 'forecast-detail' });
    expect(forecast.detail).toHaveBeenLastCalledWith(storeId, variantId);
    await expect(exec.call(storeId, 'metrico_get_inventory', { view: 'forecast', status: 'SOON' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_inventory', { view: 'forecast', sort: 'available_asc' })).rejects.toThrow();
    expect(INVENTORY_MCP_TOOLS[0]!.description).toMatch(/days of cover/);
    expect(INVENTORY_MCP_TOOLS[0]!.description).toMatch(/never 0/);
  });

  it('reads the valuation with the same schema as REST (AHM-200)', async () => {
    const valuation = { read: vi.fn().mockResolvedValue({ v: 'valuation' }) };
    const exec = new InventoryMcpToolExecutor(fake() as never, demandFake() as never, undefined, undefined, valuation as never);
    expect(await exec.call(storeId, 'metrico_get_inventory', { view: 'valuation', groupBy: 'collection', slowMovingDays: 60, onlySlowMoving: true, sort: 'units_desc', limit: 5, variantId })).toEqual({ v: 'valuation' });
    expect(valuation.read).toHaveBeenLastCalledWith(storeId, { sort: 'units_desc', limit: 5, groupBy: 'collection', slowMovingDays: 60, onlySlowMoving: 'true', variantId });
    await exec.call(storeId, 'metrico_get_inventory', { view: 'valuation' });
    expect(valuation.read).toHaveBeenLastCalledWith(storeId, {});
    await expect(exec.call(storeId, 'metrico_get_inventory', { view: 'valuation', groupBy: 'brand' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_inventory', { view: 'valuation', sort: 'urgency' })).rejects.toThrow();
    await expect(exec.call(storeId, 'metrico_get_inventory', { view: 'valuation', slowMovingDays: 0 })).rejects.toThrow();
    expect(INVENTORY_MCP_TOOLS[0]!.description).toMatch(/never valued at 0/);
  });

  it('rejects bad input', async () => {
    const exec = new InventoryMcpToolExecutor(fake() as never);
    for (const bad of [{ variantId: 'x' }, { limit: 0 }, { limit: 101 }, { state: 'X' }, { surprise: 1 }, { days: 0 }]) await expect(exec.call(storeId, 'metrico_get_inventory', bad)).rejects.toThrow();
    await expect(exec.call(storeId, 'stride_other', {})).rejects.toThrow();
  });

  it('is dispatched by the main tool executor', async () => {
    const call = vi.spyOn(inventoryMcpToolExecutor, 'call').mockResolvedValue({ same: true } as never);
    expect(await new McpToolExecutor({} as never).call(storeId, 'metrico_get_inventory', {})).toEqual({ same: true });
    call.mockRestore();
  });
});
