import { describe, expect, it, vi } from 'vitest';

const memory = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), archiveByAi: vi.fn() }));
vi.mock('../../../../src/modules/memory/memory.service.js', () => ({ memoryService: memory, MemoryService: class {}, MEMORY_AI_WRITE_KEY: 'memory-ai-write' }));

import { McpProtocolService } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { MEMORY_MCP_TOOLS } from '../../../../src/modules/mcp/tools/memory-mcp-tools.js';

const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'Claude', version: '1' } };
const call = (service: McpProtocolService, name: string, args: unknown, access: object) =>
  service.handle(
    'store',
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: meta } },
    { protocolVersion: '2026-07-28', method: 'tools/call', name },
    access as never,
  );
const text = (r: { body: unknown }) => JSON.stringify(r.body);

describe('Metrico memory over MCP', () => {
  const service = new McpProtocolService({} as never, { call: vi.fn() } as never);

  it('marks only the listing tool read-only', () => {
    const readOnly = MEMORY_MCP_TOOLS.filter((t) => t.annotations.readOnlyHint).map((t) => t.name);
    expect(readOnly).toEqual(['metrico_memory_list']);
    for (const tool of MEMORY_MCP_TOOLS) expect(tool.annotations.destructiveHint).toBe(false);
  });

  it('refuses a Viewer entirely and an analyst for writes', async () => {
    expect(text(await call(service, 'metrico_memory_list', {}, { canViewMoney: false, userId: 'u' }))).toContain('isError');
    const analyst = { canViewMoney: true, canEditSettings: false, userId: 'u' };
    expect(text(await call(service, 'metrico_memory_save', { kind: 'NOTE', title: 't', body: 'b' }, analyst))).toContain('cannot change Metrico memory');
    expect(memory.create).not.toHaveBeenCalled();
    memory.list.mockResolvedValue({ items: [], total: 0, aiWriteEnabled: false });
    expect(text(await call(service, 'metrico_memory_list', {}, analyst))).not.toContain('isError":true');
  });

  it('saves as the AI client the owner allowed, naming the client', async () => {
    memory.create.mockResolvedValue({ id: 'm1' });
    const owner = { canViewMoney: true, canEditSettings: true, userId: 'u1' };
    await call(service, 'metrico_memory_save', { kind: 'DECISION', title: 'Paused X', body: 'Below break-even' }, owner);
    expect(memory.create).toHaveBeenCalledWith('store', { kind: 'DECISION', title: 'Paused X', body: 'Below break-even' }, { source: 'AI', userId: 'u1', client: 'Claude' });
  });

  it('turns a refused write (switch off) into a plain tool error, not a crash', async () => {
    memory.create.mockRejectedValue(Object.assign(new Error('Saving to Metrico memory is switched off for this store.'), { code: 'X' }));
    const owner = { canViewMoney: true, canEditSettings: true, userId: 'u1' };
    const result = await call(service, 'metrico_memory_save', { kind: 'NOTE', title: 't', body: 'b' }, owner);
    expect(result.status).toBe(200);
  });
});
