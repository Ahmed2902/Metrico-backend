import { describe, expect, it, vi } from 'vitest';

import { nextSteps } from '../../../../src/modules/mcp/tools/mcp-start-here.js';
import { ADVISOR_MCP_TOOLS } from '../../../../src/modules/mcp/tools/advisor-mcp-tools.js';
import { McpToolExecutor, MCP_TOOLS } from '../../../../src/modules/mcp/tools/mcp-tools.js';
import { MEMORY_MCP_TOOLS } from '../../../../src/modules/mcp/tools/memory-mcp-tools.js';

describe('metrico_start_here', () => {
  const listed = new Set([...MCP_TOOLS, ...ADVISOR_MCP_TOOLS, ...MEMORY_MCP_TOOLS].map((t) => t.name));

  it('only points at tools that exist', () => {
    for (const mode of ['none', 'bosta'] as const) for (const s of nextSteps(mode)) expect(listed.has(s.tool), s.tool).toBe(true);
  });

  it('never offers the courier tool as answerable without a courier', () => {
    const without = nextSteps('none').find((s) => s.tool === 'metrico_get_delivery')!;
    expect(without.when).toMatch(/courier is needed|connect one/i);
    const withBosta = nextSteps('bosta').find((s) => s.tool === 'metrico_get_delivery')!;
    expect(withBosta.when).toMatch(/delivery rate/i);
  });

  it('puts the daily brief first and every step has a question and a reason', () => {
    const steps = nextSteps('none');
    expect(steps[0]!.tool).toBe('metrico_get_daily_brief');
    expect(steps.map((s) => s.tool)).toContain('metrico_get_snapshot');
    for (const s of steps) {
      expect(s.question.length).toBeGreaterThan(10);
      expect(s.when.length).toBeGreaterThan(10);
    }
  });

  it('returns the store, the courier mode, the rules and the next steps for the token’s store only', async () => {
    const reads = { context: vi.fn(async () => ({ store: { id: 's1', name: 'Shop' }, integrations: { shopify: { status: 'ACTIVE' } }, knowledge: { huge: true } })) };
    const courierMode = { get: vi.fn(async () => 'bosta' as const) };
    const executor = new McpToolExecutor(reads as never, {} as never, {} as never, courierMode, { isEnabled: async () => false });
    const result = (await executor.call('s1', 'metrico_start_here', {})) as Record<string, any>;
    expect(reads.context).toHaveBeenCalledWith('s1');
    expect(courierMode.get).toHaveBeenCalledWith('s1');
    expect(result.courierMode).toBe('bosta');
    expect(result.store).toEqual({ id: 's1', name: 'Shop' });
    expect(result.knowledge).toBeUndefined();
    expect(result.rules.length).toBeGreaterThan(2);
    expect(result.nextSteps[0].tool).toBe('metrico_get_daily_brief');
    expect(result.nextSteps.some((s: { tool: string }) => s.tool === 'metrico_get_expenses')).toBe(false);
    expect(result.nextSteps.some((s: { tool: string }) => s.tool === 'metrico_get_cash_forecast')).toBe(false);
    expect(nextSteps('none', { cashForecast: true }).some((s) => s.tool === 'metrico_get_cash_forecast')).toBe(true);
    expect(nextSteps('none', { expenses: true }).some((s) => s.tool === 'metrico_get_expenses')).toBe(true);
  });

  it('rejects arguments, like every other tool without inputs', async () => {
    const executor = new McpToolExecutor({} as never, {} as never, {} as never, { get: async () => 'none' as const });
    await expect(executor.call('s1', 'metrico_start_here', { storeId: 'other' })).rejects.toThrow();
  });

  it('an old stride_ name is answered by the new tool', async () => {
    const reads = { context: vi.fn(async () => ({ store: 'x' })) };
    const executor = new McpToolExecutor(reads as never, {} as never, {} as never, { get: async () => 'none' as const });
    await expect(executor.call('s1', 'stride_get_context', {})).resolves.toEqual({ store: 'x' });
  });
});
