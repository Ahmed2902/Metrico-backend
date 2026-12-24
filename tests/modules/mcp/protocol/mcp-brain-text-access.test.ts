import { describe, expect, it, vi } from 'vitest';

import { HIDDEN_BRAIN_TEXT } from '../../../../src/modules/business-knowledge/brain-visibility.js';
import { McpProtocolService } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';

const SECRET = 'Never spend above 5000 a day';
const context = { brandVoice: { voice: 'Warm' }, rules: [SECRET], notes: [{ text: SECRET, author: 'Ann', date: '2026-12-01' }], personas: [] };
const service = new McpProtocolService({} as never, { call: vi.fn().mockResolvedValue(context) } as never, { context: vi.fn().mockResolvedValue(context) } as never);
const ask = async (method: string, params: unknown, canViewMoney: boolean) => JSON.stringify((await service.handle('store', { jsonrpc: '2.0', id: 1, method, params }, {}, { canViewMoney, userId: 'u' })).body);

describe('the merchant\u2019s rules and notes over MCP', () => {
  it.each([
    ['tools/call', { name: 'metrico_get_brain_context', arguments: {} }],
    ['tools/call', { name: 'stride_get_brain_context', arguments: {} }],
    ['resources/read', { uri: 'metrico://brain/context' }],
    ['resources/read', { uri: 'stride://brain/context' }],
  ])('%s %j hides their text from a Viewer only', async (method, params) => {
    const viewer = await ask(method, params, false);
    expect(viewer).not.toContain('5000');
    expect(viewer).toContain(HIDDEN_BRAIN_TEXT);
    expect(viewer).toContain('Warm');
    expect(await ask(method, params, true)).toContain(SECRET);
  });
});
