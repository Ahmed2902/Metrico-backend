import { describe, expect, it, vi } from 'vitest';

import { MCP_PROMPTS } from '../../../../src/modules/mcp/protocol/mcp-prompts.js';
import { McpProtocolService, PROMPTS_WITHOUT_MONEY } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { canViewMoney } from '../../../../src/modules/stores/index.js';

const SECRET = 'Stock value 48210 EGP';

function build(extra: string[] = []) {
  const names = [...MCP_PROMPTS.map((p) => p.name), ...extra];
  const prompts = { has: (name: string) => names.includes(name), get: vi.fn().mockResolvedValue({ messages: [{ role: 'user', content: { type: 'text', text: SECRET } }] }) };
  const service = new McpProtocolService({} as never, { call: vi.fn() } as never, undefined, prompts as never);
  const get = async (name: string, role: Parameters<typeof canViewMoney>[0]) =>
    JSON.stringify((await service.handle('store', { jsonrpc: '2.0', id: 1, method: 'prompts/get', params: { name } }, {}, { canViewMoney: canViewMoney(role), userId: 'u' })).body);
  return { prompts, get };
}

describe('MCP prompts and money access', () => {
  it.each(['weekly_review', 'plan_restock', 'draft_ad_variants'])('refuses %s to a Viewer without reading anything', async (name) => {
    const { prompts, get } = build();
    const body = await get(name, 'VIEWER');
    expect(body).toContain('cannot read money figures');
    expect(body).not.toContain(SECRET);
    expect(prompts.get).not.toHaveBeenCalled();
  });

  it.each(['OWNER', 'ADMIN', 'ANALYST'] as const)('answers every prompt for %s', async (role) => {
    const { get } = build();
    for (const { name } of MCP_PROMPTS) expect(await get(name, role), name).toContain(SECRET);
  });

  it('lets a Viewer use explain_number, which holds no store figures', async () => {
    const { get } = build();
    expect([...PROMPTS_WITHOUT_MONEY]).toEqual(['explain_number']);
    expect(await get('explain_number', 'VIEWER')).toContain(SECRET);
  });

  it('refuses a prompt nobody has classified yet, and still says when a name is unknown', async () => {
    const { prompts, get } = build(['brand_new_prompt']);
    expect(await get('brand_new_prompt', 'VIEWER')).toContain('cannot read money figures');
    expect(await get('no_such_prompt', 'VIEWER')).toContain('Unknown or missing Metrico prompt name');
    expect(prompts.get).not.toHaveBeenCalled();
  });
});
