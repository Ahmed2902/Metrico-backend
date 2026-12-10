import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { CLIENT_GUIDES_DOC_PATH, renderClientGuides } from '../../../../src/modules/mcp/clients/client-guides-doc.js';
import { CLIENT_GUIDES, MCP_URL_PLACEHOLDER, guideWithUrl } from '../../../../src/modules/mcp/clients/client-guides.js';
import { McpOAuthService } from '../../../../src/modules/mcp/oauth/mcp-oauth.service.js';
import { MCP_RESOURCES } from '../../../../src/modules/mcp/protocol/mcp-protocol.service.js';
import { vi } from 'vitest';

describe('AI client guides (AHM-223)', () => {
  it('there is one guide for each of the five clients', () => {
    expect(CLIENT_GUIDES.map((g) => g.id).sort()).toEqual(['chatgpt', 'claude-ai', 'claude-code', 'codex', 'cursor']);
  });

  it('docs/MCP_CLIENT_GUIDES.md matches the guide data', () => {
    const rendered = renderClientGuides();
    if (process.env.UPDATE_MCP_GUIDES === '1') writeFileSync(CLIENT_GUIDES_DOC_PATH, rendered);
    expect(readFileSync(CLIENT_GUIDES_DOC_PATH, 'utf8'), 'run `npm run mcp:guides`').toBe(rendered);
  });

  it('every guide gives steps, a limit, and a way to confirm with a real account', () => {
    for (const guide of CLIENT_GUIDES) {
      expect(guide.steps.length, guide.id).toBeGreaterThanOrEqual(3);
      expect(guide.limits.length, guide.id).toBeGreaterThan(0);
      expect(guide.needsAccount.length, guide.id).toBeGreaterThan(0);
      expect(guide.steps.join(' ')).toContain('read-only');
    }
  });

  it('the MCP address appears in every guide and is replaced when shown', () => {
    for (const guide of CLIENT_GUIDES) {
      const raw = JSON.stringify(guide);
      expect(raw, guide.id).toContain(MCP_URL_PLACEHOLDER);
      const shown = JSON.stringify(guideWithUrl(guide, 'https://api.metrico.test/mcp'));
      expect(shown).not.toContain(MCP_URL_PLACEHOLDER);
      expect(shown).toContain('https://api.metrico.test/mcp');
    }
  });

  it('copyable commands and configs use the documented formats', () => {
    const byId = Object.fromEntries(CLIENT_GUIDES.map((g) => [g.id, g]));
    expect(byId['claude-code']!.configs[0]!.content).toBe(`claude mcp add --transport http metrico ${MCP_URL_PLACEHOLDER}`);
    const cursor = guideWithUrl(byId.cursor!, 'https://x/mcp').configs[0]!;
    expect(JSON.parse(cursor.content)).toEqual({ mcpServers: { metrico: { url: 'https://x/mcp' } } });
    expect(byId.codex!.configs.find((c) => c.language === 'toml')!.content).toContain('[mcp_servers.metrico]');
  });

  it('every redirect a guide lists can be registered by that client', async () => {
    const service = new McpOAuthService({ createRegisteredClient: vi.fn(async () => undefined) } as never);
    for (const guide of CLIENT_GUIDES) {
      for (const redirect of guide.redirects) {
        const concrete = redirect.replace('<random port>', '49152');
        await expect(service.registerClient({ client_name: guide.name, redirect_uris: [concrete] }), `${guide.id} ${concrete}`).resolves.toBeDefined();
      }
    }
  });

  it('what the guides say about prompts and resources matches the server', () => {
    // Metrico publishes resources and no prompts; the guides must not promise more.
    expect(MCP_RESOURCES.length).toBeGreaterThan(0);
    for (const guide of CLIENT_GUIDES) expect(guide.prompts).toMatch(/no prompts/);
  });
});
