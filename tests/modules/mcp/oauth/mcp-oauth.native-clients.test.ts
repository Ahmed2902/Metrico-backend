import { describe, expect, it, vi } from 'vitest';

import { McpOAuthService } from '../../../../src/modules/mcp/oauth/mcp-oauth.service.js';

const service = () => new McpOAuthService({ createRegisteredClient: vi.fn(async () => undefined) } as never);
const register = (redirect: string) => service().registerClient({ client_name: 'client', redirect_uris: [redirect] });

describe('desktop AI clients can register (AHM-223)', () => {
  it.each([
    ['Claude Code', 'http://localhost:54321/callback'],
    ['Codex', 'http://127.0.0.1:49152/callback'],
    ['Cursor (localhost build)', 'http://localhost:8787/callback'],
    ['IPv6 loopback', 'http://[::1]:3000/callback'],
    ['Cursor (custom scheme, current)', 'cursor://anysphere.cursor-mcp/oauth/callback'],
    ['Cursor (custom scheme, earlier)', 'cursor://anysphere.cursor-retrieval/oauth/user-metrico/callback'],
    ['Claude.ai', 'https://claude.ai/api/mcp/auth_callback'],
  ])('%s redirect is accepted', async (_name, redirect) => {
    await expect(register(redirect)).resolves.toMatchObject({ redirect_uris: [redirect], token_endpoint_auth_method: 'none' });
  });

  it.each([
    ['another app’s scheme', 'myapp://oauth/callback'],
    ['a cursor host we do not know', 'cursor://evil.example/oauth/callback'],
    ['a cursor path outside /oauth/', 'cursor://anysphere.cursor-mcp/other'],
    ['plain http on a real host', 'http://client.example/callback'],
    ['a fragment', 'cursor://anysphere.cursor-mcp/oauth/callback#x'],
    ['javascript:', 'javascript:alert(1)'],
  ])('%s is refused', async (_name, redirect) => {
    await expect(register(redirect)).rejects.toMatchObject({ code: 'MCP_INVALID_REDIRECT_URI' });
  });
});
