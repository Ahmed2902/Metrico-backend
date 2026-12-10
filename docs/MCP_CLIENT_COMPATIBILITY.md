# MCP client compatibility matrix

This file is the release-facing compatibility matrix for Metrico's single remote MCP endpoint.

| Capability | ChatGPT custom MCP | Claude remote MCP | Generic remote MCP client |
| --- | --- | --- | --- |
| HTTPS `/mcp` endpoint | Supported | Supported | Required |
| Streamable HTTP JSON responses | Supported | Supported | Supported |
| OAuth protected-resource discovery | Supported | Supported | Supported |
| Authorization code + PKCE S256 | Supported | Supported | Supported |
| Public-client DCR | Supported fallback | Supported | Supported |
| Client ID Metadata Document (CIMD) | Supported | Accepted when client uses it | Supported |
| Refresh tokens via `offline_access` | Supported | Supported | Supported |
| Per-tool OAuth `securitySchemes` | Published | Harmless/portable | Published |
| MCP 2026-07-28 stateless era | Preferred | Supported when client negotiates it | Supported |
| MCP 2025-11-25 compatibility path | Supported stateless fallback | Supported stateless fallback | Supported stateless fallback |
| MCP 2025-06-18 compatibility path | Supported stateless fallback | Supported stateless fallback | Supported stateless fallback |
| MCP 2025-03-26 compatibility path | Supported stateless fallback | Supported stateless fallback | Supported stateless fallback |

Client names are validation targets, not branches in the business layer. Shopify, advertising, Pixel, attribution, billing, privacy, and recommendation behavior remain client-independent.

The legacy compatibility path intentionally remains stateless: Metrico's read-only V1 surface does not create sticky application sessions merely to serve older Streamable HTTP clients. Protocol/version handling stays isolated in the transport layer.

## Five supported clients (AHM-223)

Setup steps and copyable config for each client are in [MCP_CLIENT_GUIDES.md](./MCP_CLIENT_GUIDES.md) (generated from
`src/modules/mcp/clients/client-guides.ts`, which also feeds the AI Connections page).

| | Claude.ai | ChatGPT | Claude Code | Cursor | Codex |
| --- | --- | --- | --- | --- | --- |
| How it connects | Custom connector | Developer-mode connector | `claude mcp add --transport http` | `mcp.json` `url` | `config.toml` `[mcp_servers]` |
| OAuth registration | DCR or CIMD | CIMD, DCR fallback | DCR | DCR | DCR |
| Sign-in return address | `https://claude.ai/api/mcp/auth_callback` (and `claude.com`) | `https://chatgpt.com/connector_platform_oauth_redirect` | `http://localhost:<port>/callback` | `http://localhost:8787/callback`, or `cursor://anysphere.cursor-mcp/oauth/callback` | `http://127.0.0.1:<port>/callback` |
| Protocol revision | 2025-11-25 / 2025-06-18 | 2025-11-25 / 2025-06-18 | 2025-11-25 | 2025-06-18 / 2025-11-25 | 2025-06-18 / 2025-11-25 |
| Tools | Shown | Shown | Shown | Shown | Shown |
| Resources (3) | Listed | Not shown | Listed (`@`) | Not confirmed | Not confirmed |
| Prompts | None published | None published | None published | None published | None published |

What the server proves in tests (every client): the registration accepts each return address in the table; the endpoint negotiates
each protocol revision above; tools carry OAuth `securitySchemes`; a revoked or expired token is refused; every tool is read-only.

**Fix found while preparing this table.** Cursor registers a `cursor://` return address in some builds. Metrico accepted only
HTTPS and loopback addresses, so those builds could not register. Registration now also accepts exactly
`cursor://anysphere.cursor-mcp/oauth/…` and `cursor://anysphere.cursor-retrieval/oauth/…` (see
`src/modules/mcp/oauth/native-app-redirects.ts`); any other private-use scheme is still refused. Tests:
`tests/modules/mcp/oauth/mcp-oauth.native-clients.test.ts`.

**Still to confirm with a real account** (Ahmed, as a comment on AHM-223): each client below was checked against the vendor's
published setup, not against a live account.

| Client | To confirm |
| --- | --- |
| Claude.ai | Add the connector, sign in, call a tool; the three resources are listed |
| ChatGPT | Create the developer-mode connector, sign in, call a tool |
| Claude Code | `claude mcp add`, `/mcp` Authenticate, call a tool |
| Cursor | Add `mcp.json`, sign in, call a tool; note which return address the installed build sends |
| Codex | `codex mcp add`, `codex mcp login metrico`, call a tool |

## Request-path performance and failure-boundary invariants

- Immutable tool descriptors, OAuth security metadata, tool-name lookup, and resource-URI lookup are created once at module load instead of rebuilt or linearly scanned for every MCP call.
- Unsupported provider/action combinations and missing paid-media detail identifiers are rejected before billing or provider reads.
- Broad paid-media search performs one active-plan read for the normal Pro/multi-channel path. An Essentials store with an already selected provider is resolved directly from that plan state. Only the temporary no-selection state falls back to per-provider read-only checks, and those checks run concurrently.
- Independent decision-setting reads run concurrently.
- Advisor search remains deliberately bounded to at most 100 candidates per requested surface and executes independent surface reads concurrently; it is not an unbounded database or full-text search endpoint.
- Unexpected provider/database failures are logged internally and reduced to a generic external MCP error; only client-actionable non-5xx `AppError` messages cross the external advisor boundary.
- Response serialization is bounded by the MCP controller's context-size guard, and the external advisor remains read-only.

Any future LLM client should first be tested against this same standards contract. Add provider-specific transport metadata only when the provider demonstrably requires it; do not fork Metrico's tools or business logic per model vendor.
