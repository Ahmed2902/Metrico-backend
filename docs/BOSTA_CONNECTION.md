# Bosta connection (API key + webhooks)

Status: implemented for the **documented** API-key and webhook path (AHM-206). Nothing here has been run against a real Bosta account yet (AHM-204), so every Bosta fact below is **Docs-only** until that happens. OAuth and partner access are not available: Bosta documents only a merchant-created API key. When Bosta grants partner access, only the connect step changes; the webhook receiver, shipment model and mapping stay.

## What the merchant does

1. Bosta dashboard → Settings → Security & API → create an API key with the **Read Only** role (Metrico never writes to Bosta).
2. In Metrico, connect Bosta with that key. Metrico returns, once, a webhook URL, a header name and a header value.
3. In the Bosta dashboard, add that URL as the webhook and set the custom authorisation header to the given name and value.

Bosta fires the webhook on every state change, not on creation.

## Endpoints

| Method and path | Who | Purpose |
|---|---|---|
| `GET /v1/stores/:storeId/integrations/bosta/status` | store member | Connected state, webhook URL, last sync. Never returns the key or the secret. |
| `POST .../bosta/connect` `{ apiKey }` | OWNER/ADMIN | Stores the key encrypted, issues the webhook URL and secret, returns them once. Reconnect replaces both. |
| `POST .../bosta/webhook/rotate` | OWNER/ADMIN | New URL and secret; the old pair stops working at once. |
| `POST .../bosta/disconnect` | OWNER/ADMIN | Status `DISCONNECTED`; key, secret and URL token erased. Shipments and history stay. Works even when the flag is off. |
| `POST /v1/integrations/bosta/webhooks/:token` | Bosta | Public receiver. |

All store routes are hidden (404) unless the `bosta-integration` flag is on for the store. Verification is reported as `UNVERIFIED`: Metrico does not call Bosta with the key yet, because the read endpoints are not confirmed (see below).

## Receiver rules

- **Authentication:** path token (192-bit random, unique per connection) plus a shared secret in the `x-metrico-webhook-key` header, compared in constant time. Bosta documents no signature, event id or retry policy, so these are the only controls available. Unknown token → 404, wrong or missing secret → 401, body that is not a status change → 400.
- **Dedupe (SHP-09):** the delivery id is a hash of connection, shipment id, state and timestamp. A replay is stored once and applied once.
- **Inbox first:** the delivery is stored in `WebhookDelivery` (provider `BOSTA`) before it is applied, so it is not lost if applying fails. Applying runs immediately; a failed delivery is retried with backoff (5 attempts) by a sweep that the daily retention worker runs, because the worker signal trigger has no BOSTA task. Retries after a failure are therefore not instant.
- **Order (SHP-11):** a notification changes the current status only if its `timeStamp` is not older than the one already applied. Older ones still go into history. `timeStamp` is milliseconds in Bosta's example; a value below 1e11 is read as seconds.
- **Mapping (SHP-10):** the (type, state) pair is mapped using the table in `COURIER_DATA_CONTRACT.md`. An unknown pair, an unknown type or a missing type is never guessed: unknown pair → status `UNKNOWN`; missing type → the current status is kept. State 104 (archived) keeps the current status.
- **Privacy:** the body is parsed loosely but only the documented fields are stored (inbox and `raw`). Receiver name, phone and address are dropped before storage.
- **Atomic:** shipment row and history event are written in one transaction; the history key makes a replay add nothing.

## Not built yet, and why

| Item | Blocked on |
|---|---|
| Verify the key on connect, import shipment history, poll to repair missed webhooks (AHM-207) | Bosta read endpoints, paging and response fields are not confirmed. The API reference is a client-rendered page; third-party evidence says search is `POST /deliveries/search`, which is not enough to build on. |
| Webhook retry behaviour | Not documented. A missed webhook is repaired only once polling exists. |
| Fees, COD settlement, currency | Not in the webhook body. `currencyCode` stays empty rather than assumed. |
| OAuth / partner access | Bosta partnership approval. |

Questions for Bosta support are recorded on AHM-206.
