import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { McpProtocolService, MONEY_ONLY_TOOLS } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';

const FOLDER = new URL('../../../../src/modules/mcp/tools/', import.meta.url);

describe('a Viewer and the tools that answer with money', () => {
  // The shape of a real explain answer: `addsUp` holds the figure under names that do not say money.
  const answer = { metric: 'netProfit', unit: 'AMOUNT', currency: 'EGP', value: 48213.55, inputs: [], addsUp: { computed: 48213.55, headline: 48213.55, matches: true } };
  const call = vi.fn().mockResolvedValue(answer);
  const service = new McpProtocolService({} as never, { call } as never, {} as never);
  const ask = async (name: string, canViewMoney: boolean) =>
    JSON.stringify((await service.handle('store', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }, {}, { canViewMoney, userId: 'u' })).body);

  it.each(['metrico_explain_metric', 'metrico_what_if', 'metrico_get_health_score', 'metrico_get_guardrails', 'metrico_get_month_pace'])('%s is refused before anything is read', async (name) => {
    call.mockClear();
    const viewer = await ask(name, false);
    expect(viewer).toContain('cannot read money figures');
    expect(viewer).not.toContain('48213');
    expect(call).not.toHaveBeenCalled();
    expect(await ask(name, true)).toContain('48213.55');
  });

  it('every tool that reads the business-performance module is one of them, as its screens are', () => {
    const readers = readdirSync(FOLDER).map((file) => readFileSync(new URL(file, FOLDER), 'utf8')).filter((text) => text.includes("business-performance/index.js'"));
    const tools = readers.flatMap((text) => [...text.matchAll(/name: '(metrico_[a-z_]+)'/g)].map((match) => match[1]!));
    expect(tools.length).toBeGreaterThan(8);
    expect(tools.filter((name) => !MONEY_ONLY_TOOLS.has(name))).toEqual([]);
  });
});
