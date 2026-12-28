import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/modules/memory/memory.service.js', () => ({ memoryService: { list: vi.fn() }, MemoryService: class {} }));

import { buildMetric } from '../../../../src/modules/analytics-core/index.js';
import { ADVISOR_MCP_TOOLS, brief, campaignVerdict, productVerdict } from '../../../../src/modules/mcp/tools/advisor-mcp-tools.js';
import { slimSnapshot } from '../../../../src/modules/mcp/tools/mcp-tools.js';

describe('advisor tools', () => {
  it('are all read-only and take no store id', () => {
    for (const tool of ADVISOR_MCP_TOOLS) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(JSON.stringify(tool.inputSchema)).not.toContain('storeId');
    }
    expect(ADVISOR_MCP_TOOLS.map((t) => t.name)).toEqual([
      'metrico_get_daily_brief', 'metrico_get_action_queue', 'metrico_get_changes', 'metrico_get_verdicts', 'metrico_get_forecast', 'metrico_get_benchmarks',
    ]);
  });

  it('judges a campaign against the target only with evidence and enough spend, never guessing a target', () => {
    const base = { spend: 100, roas: 3, targetRoas: 2, evidence: true };
    expect(campaignVerdict({ ...base, evidence: false }).verdict).toBe('UNKNOWN');
    expect(campaignVerdict({ ...base, spend: 5 }).verdict).toBe('LEARNING');
    expect(campaignVerdict({ ...base, spend: null }).verdict).toBe('LEARNING');
    expect(campaignVerdict({ ...base, roas: null }).verdict).toBe('UNKNOWN');
    expect(campaignVerdict({ ...base, targetRoas: null }).verdict).toBe('NEEDS_TARGET');
    expect(campaignVerdict(base).verdict).toBe('SCALE');
    expect(campaignVerdict({ ...base, roas: 2 }).verdict).toBe('KEEP');
    expect(campaignVerdict({ ...base, roas: 1.2 }).verdict).toBe('CUT');
  });

  it('gives a product one plain verdict, most urgent first', () => {
    const base = { advice: null, contribution: 10, marginPct: 30, targetMarginPct: 20, soldUnits: 5 };
    expect(productVerdict({ ...base, advice: 'RESTOCK' }).verdict).toBe('RESTOCK');
    expect(productVerdict({ ...base, contribution: -4 }).verdict).toBe('LOSING_MONEY');
    expect(productVerdict({ ...base, advice: 'RESTOCK_SOON' }).verdict).toBe('RESTOCK');
    expect(productVerdict({ ...base, advice: 'CHECK_RETURNS' }).verdict).toBe('FIX_RETURNS');
    expect(productVerdict({ ...base, advice: 'REVIEW_STALLED' }).verdict).toBe('REVIEW_STALLED');
    expect(productVerdict(base).verdict).toBe('STAR');
    expect(productVerdict({ ...base, targetMarginPct: null }).verdict).toBe('OK');
    expect(productVerdict({ ...base, contribution: null, marginPct: null }).verdict).toBe('OK');
  });
});

describe('the brief snapshot', () => {
  it('drops daily series, the knowledge block and dashboard lists, and says what was left out', () => {
    const slim = slimSnapshot({
      data: 1,
      context: { store: { id: 's' }, knowledge: { huge: true } },
      dashboardSections: { inventory: [1, 2, 3] },
      overview: { metrics: { revenue: { value: 5, series: { current: [1, 2, 3] } } } },
    }) as Record<string, any>;
    expect(slim.context).toEqual({ store: { id: 's' } });
    expect(slim.dashboardSections).toBeUndefined();
    expect(slim.overview.metrics.revenue).toEqual({ value: 5 });
    expect(slim.detail).toBe('brief');
    expect(slim.left_out).toMatch(/detail=full/);
  });
});

describe('a metric of the brief', () => {
  it('gives the change as a percent number, and nothing without a comparison', () => {
    expect(brief(buildMetric({ value: 150, previous: 120, goodWhen: 'up' }))).toEqual({ value: 150, previous: 120, changePct: 25, state: 'MEASURED', goodWhen: 'up' });
    expect(brief(buildMetric({ value: null, previous: 120, goodWhen: 'up' }))).toMatchObject({ value: null, changePct: null, state: 'UNKNOWN' });
  });
});
