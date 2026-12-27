import { describe, expect, it, vi } from 'vitest';
import { IntelligenceController } from '../../../src/modules/intelligence/core/intelligence.controller.js';

describe('the snapshot route', () => {
  it('leaves out the rules whose answer now comes from the per-variant stock forecast', async () => {
    const recommendations = ['inventory_runway_risk', 'inventory_spend_conflict', 'provider_roas_margin_trap'].map((ruleId) => ({ ruleId }));
    const attach = vi.fn(async (_store: string, rows: unknown[]) => rows);
    const controller = new IntelligenceController({} as never, { read: async () => ({ recommendations }) } as never, {} as never, { attach } as never);
    const json = vi.fn();
    const res = { locals: {}, status: () => ({ json }) };
    await controller.snapshot({ context: { storeId: 's' }, query: {} } as never, res as never);
    expect(json.mock.calls[0]![0].recommendations).toEqual([{ ruleId: 'provider_roas_margin_trap' }]);
  });
});
