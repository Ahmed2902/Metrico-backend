/**
 * Setup guides for the five AI clients a merchant can connect (AHM-223, 10.2).
 *
 * The data lives here so one source feeds `docs/MCP_CLIENT_GUIDES.md` (generated, checked by a test) and the AI Connections
 * page (AHM-224). `{{MCP_URL}}` is replaced with the store's real MCP address when a guide is shown.
 *
 * `confirmed` says what the server-side tests prove. `needsAccount` lists what only a person with a real account can confirm;
 * those items stay open until Ahmed confirms them in a comment on the issue.
 */
export type ClientId = 'claude-ai' | 'chatgpt' | 'claude-code' | 'cursor' | 'codex';

export interface ClientConfig {
  label: string;
  language: 'bash' | 'json' | 'toml';
  content: string;
}
export interface ClientGuide {
  id: ClientId;
  name: string;
  /** One line shown on the setup card. */
  summary: string;
  /** How the client signs in. */
  oauth: string;
  /** Redirect addresses the client uses; all are accepted by Metrico's registration. */
  redirects: string[];
  /** MCP protocol revision the client is expected to negotiate. */
  protocol: string;
  /** What the client shows of the three MCP features. Metrico publishes tools and resources, no prompts. */
  tools: string;
  resources: string;
  prompts: string;
  steps: string[];
  configs: ClientConfig[];
  limits: string[];
  needsAccount: string[];
}

export const MCP_URL_PLACEHOLDER = '{{MCP_URL}}';

export const CLIENT_GUIDES: readonly ClientGuide[] = [
  {
    id: 'claude-ai',
    name: 'Claude.ai',
    summary: 'Add Metrico as a custom connector in Claude, then ask about your store.',
    oauth: 'Dynamic client registration or a client ID metadata document, authorization code with PKCE S256, refresh tokens.',
    redirects: ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'],
    protocol: '2025-11-25 or 2025-06-18 (2026-07-28 when the client negotiates it)',
    tools: 'Shown and callable',
    resources: 'Listed; the user can attach them to a chat',
    prompts: 'Not applicable: Metrico publishes no prompts',
    steps: [
      'In Claude, open Customize, then Connectors.',
      'Choose Add custom connector.',
      `Enter the Metrico address: ${MCP_URL_PLACEHOLDER}`,
      'Choose Connect and sign in to Metrico. Pick the store to connect and approve read-only access.',
      'Start a chat, turn the Metrico connector on, and ask “Use metrico_start_here, then tell me how the store is doing”.',
    ],
    configs: [],
    limits: [
      'On Team and Enterprise plans an Owner may need to add the connector for the organization first.',
      'Claude reads Metrico only; it cannot change anything in your store or ad accounts.',
    ],
    needsAccount: ['Add the connector on a Claude Pro or Team account and call a tool.', 'Confirm the connector shows the three Metrico resources.'],
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    summary: 'Add Metrico as a custom connector in ChatGPT developer mode.',
    oauth: 'Client ID metadata document (preferred) with dynamic client registration as the fallback, PKCE S256, refresh tokens.',
    redirects: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    protocol: '2025-11-25 or 2025-06-18 (2026-07-28 when the client negotiates it)',
    tools: 'Shown and callable',
    resources: 'Not shown in the chat; tools return the same data',
    prompts: 'Not applicable: Metrico publishes no prompts',
    steps: [
      'In ChatGPT, open Settings, then Connectors, and turn on Developer mode (an eligible plan is needed).',
      'Choose Create, then enter a name (Metrico) and this address: ' + MCP_URL_PLACEHOLDER,
      'Choose OAuth when asked how to authenticate.',
      'Sign in to Metrico, pick the store, and approve read-only access.',
      'In a new chat, add the Metrico connector from the tools menu and ask “How is my store performing?”.',
    ],
    configs: [],
    limits: [
      'Developer-mode connectors are available only on some ChatGPT plans and workspaces; a workspace admin may need to allow them.',
      'ChatGPT reads tool results only; resources are not surfaced in the chat.',
    ],
    needsAccount: ['Create the connector on a Plus, Pro or Team account and call a tool.'],
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    summary: 'One command adds Metrico to Claude Code; sign in from /mcp.',
    oauth: 'Dynamic client registration, authorization code with PKCE S256 on a temporary localhost address, refresh tokens.',
    redirects: ['http://localhost:<random port>/callback'],
    protocol: '2025-11-25 (2026-07-28 when the client negotiates it)',
    tools: 'Shown and callable',
    resources: 'Listed; attach with @ in the prompt',
    prompts: 'Not applicable: Metrico publishes no prompts',
    steps: [
      'Run the command below in your terminal.',
      'Start Claude Code, run /mcp, choose metrico, then Authenticate. Your browser opens Metrico.',
      'Sign in, pick the store, and approve read-only access.',
      'Run /mcp again: metrico should show as connected. Ask “Use metrico_start_here, then tell me how the store is doing”.',
    ],
    configs: [
      { label: 'Add the server', language: 'bash', content: `claude mcp add --transport http metrico ${MCP_URL_PLACEHOLDER}` },
      { label: 'Check the connection', language: 'bash', content: 'claude mcp list' },
    ],
    limits: [
      'Add --scope user to make Metrico available in every project instead of only the current one.',
      'The sign-in needs a browser on the same machine. On a remote machine, use the address Claude Code prints and paste the result back.',
    ],
    needsAccount: ['Run the command, authenticate, and call a tool.'],
  },
  {
    id: 'cursor',
    name: 'Cursor',
    summary: 'Add Metrico to Cursor’s MCP settings and sign in.',
    oauth: 'Dynamic client registration, authorization code with PKCE S256, refresh tokens.',
    redirects: ['http://localhost:8787/callback', 'cursor://anysphere.cursor-mcp/oauth/callback'],
    protocol: '2025-06-18 or 2025-11-25',
    tools: 'Shown and callable',
    resources: 'Not confirmed: Cursor may not show resources',
    prompts: 'Not applicable: Metrico publishes no prompts',
    steps: [
      'Open Cursor Settings, then Tools & MCP, then Add new MCP server (this opens mcp.json).',
      'Paste the configuration below and save. Use ~/.cursor/mcp.json for every project, or .cursor/mcp.json for one project.',
      'Choose Connect next to metrico, sign in to Metrico, pick the store, and approve read-only access.',
      'In chat, ask “Use metrico_start_here, then tell me how the store is doing”.',
    ],
    configs: [
      {
        label: 'mcp.json',
        language: 'json',
        content: `{\n  "mcpServers": {\n    "metrico": {\n      "url": "${MCP_URL_PLACEHOLDER}"\n    }\n  }\n}`,
      },
    ],
    limits: [
      'Cursor has used two sign-in return addresses over time (a cursor:// link, then http://localhost:8787). Metrico accepts both.',
      'Cursor may not display MCP resources; every resource’s data is also available through a tool.',
    ],
    needsAccount: ['Add the server, sign in, and call a tool.', 'Note which return address the installed Cursor version uses (Output, then MCP logs).'],
  },
  {
    id: 'codex',
    name: 'Codex',
    summary: 'Add Metrico to Codex’s config.toml and run codex mcp login.',
    oauth: 'Dynamic client registration, authorization code with PKCE S256 on a temporary localhost address, refresh tokens.',
    redirects: ['http://127.0.0.1:<random port>/callback'],
    protocol: '2025-06-18 or 2025-11-25',
    tools: 'Shown and callable',
    resources: 'Not confirmed: Codex may not show resources',
    prompts: 'Not applicable: Metrico publishes no prompts',
    steps: [
      'Add the server to ~/.codex/config.toml (or run the command below, which writes it for you).',
      'Run codex mcp login metrico. Your browser opens Metrico.',
      'Sign in, pick the store, and approve read-only access.',
      'Start Codex and ask “Use metrico_start_here, then tell me how the store is doing”.',
    ],
    configs: [
      { label: 'Add the server', language: 'bash', content: `codex mcp add metrico --url ${MCP_URL_PLACEHOLDER}` },
      { label: 'Sign in', language: 'bash', content: 'codex mcp login metrico' },
      { label: 'config.toml', language: 'toml', content: `[mcp_servers.metrico]\nurl = "${MCP_URL_PLACEHOLDER}"` },
    ],
    limits: [
      'If a firewall needs a fixed sign-in port, set mcp_oauth_callback_port in config.toml; Metrico accepts any localhost port.',
      'Older Codex versions needed experimental_use_rmcp_client = true for OAuth; update Codex if login is not offered.',
    ],
    needsAccount: ['Add the server, run codex mcp login, and call a tool.'],
  },
];

export function guideWithUrl(guide: ClientGuide, mcpUrl: string): ClientGuide {
  const fill = (text: string) => text.split(MCP_URL_PLACEHOLDER).join(mcpUrl);
  return {
    ...guide,
    steps: guide.steps.map(fill),
    configs: guide.configs.map((config) => ({ ...config, content: fill(config.content) })),
  };
}
