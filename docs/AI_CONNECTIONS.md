# AI connections (AHM-224, 10.3)

The Connections page lists which AI clients a store has connected through MCP and lets people revoke them. Setup guides come
from the same data as [MCP_CLIENT_GUIDES.md](./MCP_CLIENT_GUIDES.md).

## API

`GET /v1/stores/:storeId/ai-connections` (any store member)

```jsonc
{
  "mcpUrl": "https://api.example.com/mcp",
  "access": { "allowed": true },                       // or { "allowed": false, "code": "PLAN_UPGRADE_REQUIRED", "message": "..." }
  "scope": "STORE",                                    // STORE for owners and admins, OWN for members
  "connections": [{
    "id": "…opaque…", "clientName": "Claude", "isYou": true,
    "user": { "id": "…", "name": "Ann", "email": "ann@example.com" },
    "firstConnectedAt": "2026-12-01T…Z", "lastUsedAt": "2026-12-05T…Z",
    "scopes": ["mcp:read"], "canRevoke": true
  }],
  "guides": [ /* Claude.ai, ChatGPT, Claude Code, Cursor, Codex: steps, configs with the real mcpUrl, limits */ ],
  "revokeNote": "A revoked client cannot renew its access. Access it already holds stops within 15 minutes."
}
```

When `access.allowed` is false the plan has no AI connections: show `access.message` with the upgrade link and still show the guides.
The list is never an error for that reason.

`DELETE /v1/stores/:storeId/ai-connections/:connectionId` → `{ "revoked": true, "accessEndsWithinMinutes": 15 }`

- Owners and admins may revoke anyone's connection; a member only their own. Someone else's connection answers 404, the same as one that does not exist.
- Revoking is never blocked by the plan: it is a security action.

## What a connection is

One person using one AI client on one store. A client renews its access about every 15 minutes while in use, and each renewal
replaces its refresh token, so a connection is the whole chain of tokens that person's client holds for the store.

- `lastUsedAt` is the last sign-in or renewal. It is not a per-call timestamp: Metrico does not write to the database on every tool call.
- `firstConnectedAt` is the oldest token the pair ever held, so a person who revoked and reconnected still shows the original date.

## Revoking

Revoking marks every refresh token of that person and client on that store revoked, and burns any authorization code that was
approved but not yet exchanged. The client can never renew again; it must be connected again from the AI client.
Access tokens already issued last up to 15 minutes, so the connection stops completely within that time. No migration.

Removing someone from the store also stops their connections on the next call, because membership is re-checked on every MCP request.
