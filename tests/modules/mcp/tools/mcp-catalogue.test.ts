import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { MCP_CATALOGUE_PATH, renderMcpCatalogue } from '../../../../src/modules/mcp/protocol/mcp-catalogue.js';
import { McpProtocolService, MCP_RESOURCES } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { DEPRECATED_TOOL_ALIASES } from '../../../../src/modules/mcp/tools/mcp-tool-names.js';
import { TOOL_GUIDANCE } from '../../../../src/modules/mcp/tools/mcp-tool-guidance.js';
import { MCP_TOOLS } from '../../../../src/modules/mcp/tools/mcp-tools.js';
import { ADVISOR_MCP_TOOLS } from '../../../../src/modules/mcp/tools/advisor-mcp-tools.js';
import { MEMORY_MCP_TOOLS } from '../../../../src/modules/mcp/tools/memory-mcp-tools.js';

const modernHeaders = (method: string, name?: string) => ({ protocolVersion: '2026-07-28', method, ...(name ? { name } : {}) });
const meta = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};

describe('the MCP catalogue (AHM-222)', () => {
  it('docs/MCP_CATALOGUE.md matches tools/list and resources/list', () => {
    const rendered = renderMcpCatalogue();
    if (process.env.UPDATE_MCP_CATALOGUE === '1') writeFileSync(MCP_CATALOGUE_PATH, rendered);
    expect(readFileSync(MCP_CATALOGUE_PATH, 'utf8'), 'run `npm run mcp:catalogue` to regenerate the document').toBe(rendered);
  });

  it('every listed tool is read-only, named metrico_*, and takes no store id (the store comes from the token)', () => {
    expect(MCP_TOOLS.length).toBeGreaterThan(0);
    for (const tool of MCP_TOOLS) {
      expect(tool.name).toMatch(/^metrico_[a-z_]+$/);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
      const properties = Object.keys((tool.inputSchema.properties ?? {}) as object).join(' ').toLowerCase();
      expect(properties).not.toMatch(/store|shop|tenant/);
    }
  });

  it('tool names are unique and no old name is still listed', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const old of Object.keys(DEPRECATED_TOOL_ALIASES)) expect(names).not.toContain(old);
    expect(names).not.toContain('metrico_get_store_context');
  });

  it('every tool says what it answers, its value states and its courier behaviour', () => {
    for (const tool of MCP_TOOLS) {
      expect(TOOL_GUIDANCE[tool.name], `${tool.name} has no guidance`).toBeDefined();
      expect(tool.description).toContain('Value states:');
      expect(tool.description).toContain('Courier:');
      expect(tool.description.length).toBeGreaterThan(80);
    }
  });

  it('every alias points to a tool that is listed', () => {
    const names = new Set(MCP_TOOLS.map((t) => t.name));
    for (const target of Object.values(DEPRECATED_TOOL_ALIASES)) expect(names.has(target)).toBe(true);
  });

  it('resources are metrico:// only', () => {
    for (const resource of MCP_RESOURCES) expect(resource.uri.startsWith('metrico://')).toBe(true);
  });

  it.each([true, false])('tools/list publishes the tools the catalogue lists, without a hidden part of Metrico (switched on: %s)', async (on) => {
    const isEnabled = vi.fn(async (_store: string, _key: string) => on);
    const service = new McpProtocolService({} as never, { call: vi.fn() } as never, undefined, undefined, { isEnabled });
    const { body } = await service.handle(
      'store',
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta } },
      modernHeaders('tools/list'),
    );
    const listed = ((body as { result: { tools: Array<{ name: string }> } }).result.tools).map((t) => t.name);
    expect(isEnabled).toHaveBeenCalledWith('store', 'cash-forecast');
    expect(listed).toEqual([...MCP_TOOLS, ...ADVISOR_MCP_TOOLS, ...MEMORY_MCP_TOOLS].map((t) => t.name).filter((name) => on || !['metrico_get_cash_forecast', 'metrico_get_profit_and_loss', 'metrico_get_who_owes_what', 'metrico_get_vat'].includes(name)));
    expect(isEnabled).toHaveBeenCalledWith('store', 'profit-and-loss');
  });
});
