import { describe, expect, it, vi } from 'vitest';

import { McpProtocolService } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { MAX_TOOL_RESPONSE_BYTES, limitResponse } from '../../../../src/modules/mcp/protocol/response-limit.js';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i, name: `Product number ${i}`, note: 'x'.repeat(80) }));

describe('limitResponse', () => {
  it('leaves a small answer exactly as it is', () => {
    const data = { rows: rows(3) };
    const result = limitResponse(data);
    expect(result.data).toBe(data);
    expect(result.truncated).toEqual([]);
  });

  it('shortens the longest list, says how many rows were cut, and stays under the limit', () => {
    const data = { window: { days: 30 }, products: rows(4000), small: rows(3) };
    const result = limitResponse(data);
    expect(JSON.stringify(result.data).length).toBeLessThanOrEqual(MAX_TOOL_RESPONSE_BYTES);
    expect(result.truncated).toHaveLength(1);
    expect(result.truncated[0]).toMatchObject({ path: 'products', total: 4000 });
    expect(result.truncated[0]!.returned).toBeLessThan(4000);
    expect((result.data as { small: unknown[]; window: unknown }).small).toHaveLength(3);
    expect((result.data as { window: unknown }).window).toEqual({ days: 30 });
  });

  it('does not change the object it was given', () => {
    const data = { products: rows(4000) };
    limitResponse(data);
    expect(data.products).toHaveLength(4000);
  });

  it('reaches lists nested inside lists and objects', () => {
    const data = { groups: [{ ads: rows(3000) }, { ads: rows(10) }] };
    const result = limitResponse(data);
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(MAX_TOOL_RESPONSE_BYTES);
    expect(result.truncated.some((t) => t.path.startsWith('groups[0].ads'))).toBe(true);
  });

  it('gives up (null data) when one huge value cannot be shortened, never a cut-off string', () => {
    const result = limitResponse({ blob: 'y'.repeat(MAX_TOOL_RESPONSE_BYTES + 10) });
    expect(result.data).toBeNull();
    expect(result.bytes).toBeGreaterThan(MAX_TOOL_RESPONSE_BYTES);
  });
});

describe('tool answers through the protocol', () => {
  const meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const call = (tools: { call: ReturnType<typeof vi.fn> }, name: string) =>
    new McpProtocolService({} as never, tools as never).handle(
      'store',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {}, _meta: meta } },
      { protocolVersion: '2026-07-28', method: 'tools/call', name },
    );

  it('shortens a huge answer and tells the client', async () => {
    const tools = { call: vi.fn(async () => ({ products: rows(5000) })) };
    const { body } = await call(tools, 'metrico_get_commerce');
    const result = (body as { result: Record<string, any> }).result;
    expect(result.isError).toBe(false);
    expect(JSON.stringify(result.structuredContent).length).toBeLessThanOrEqual(MAX_TOOL_RESPONSE_BYTES);
    expect(result._meta['metrico/truncated'][0]).toMatchObject({ path: 'products', total: 5000 });
    expect(result.content.at(-1).text).toContain('Shortened');
  });

  it('returns an error that says to narrow the question when nothing can be shortened', async () => {
    const tools = { call: vi.fn(async () => ({ blob: 'z'.repeat(MAX_TOOL_RESPONSE_BYTES * 2) })) };
    const { body } = await call(tools, 'metrico_get_commerce');
    const result = (body as { result: Record<string, any> }).result;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Narrow the question');
  });

  it('answers an old stride_ name with the new tool and says it is deprecated', async () => {
    const tools = { call: vi.fn(async () => ({ ok: true })) };
    const { body } = await call(tools, 'stride_get_delivery');
    const result = (body as { result: Record<string, any> }).result;
    expect(tools.call).toHaveBeenCalledWith('store', 'stride_get_delivery', {});
    expect(result.isError).toBe(false);
    expect(result._meta['metrico/deprecated']).toEqual({ tool: 'stride_get_delivery', use: 'metrico_get_delivery' });
    expect(result.content.at(-1).text).toContain('Use metrico_get_delivery');
  });

  it('does not mention deprecation for the new name', async () => {
    const tools = { call: vi.fn(async () => ({ ok: true })) };
    const { body } = await call(tools, 'metrico_get_delivery');
    const result = (body as { result: Record<string, any> }).result;
    expect(result._meta['metrico/deprecated']).toBeUndefined();
  });

  it('still rejects a name that never existed', async () => {
    const { body } = await call({ call: vi.fn() }, 'stride_delete_campaign');
    expect((body as { error: { code: number } }).error.code).toBe(-32602);
  });

  it('reads a resource by its old stride:// uri', async () => {
    const reads = { context: vi.fn(async () => ({ store: 'x' })) };
    const service = new McpProtocolService(reads as never, { call: vi.fn() } as never);
    const { body } = await service.handle(
      'store',
      { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'stride://store/context', _meta: meta } },
      { protocolVersion: '2026-07-28', method: 'resources/read', name: 'stride://store/context' },
    );
    const result = (body as { result: { contents: Array<{ uri: string; text: string }> } }).result;
    expect(reads.context).toHaveBeenCalledWith('store');
    expect(result.contents[0]!.uri).toBe('stride://store/context');
  });
});
