# Bosta connection (API key + webhooks)

Status: API-key connection, key validation, webhook ingestion and by-id reconciliation are implemented (AHM-206/207). They are tested with **mocked responses only**; nothing has run against a real Bosta account (AHM-204). Each Bosta fact below is labelled **Docs** (official page), **SDK** (official Bosta SDK source), **Staging** (observed unauthenticated behaviour of Bosta's staging host) or **Unconfirmed**. OAuth and partner access are not available: Bosta documents only a merchant-created API key. When Bosta grants partner access, only the connect step changes; the webhook receiver, shipment model and mapping stay.

## What the merchant does (copy for the Connections page)

1. In Bosta, open **Settings** and choose the **API Integration** tab (Docs).
2. Click **Request OTP**. Bosta sends a code to your phone. Enter it (Docs).
3. Click **Create API key**, give it a name, set the permission to **Read Only**, and click **Create** (Docs).
4. **Copy the key before clicking Done.** Bosta shows it only once (Docs).
5. In Metrico, paste the key and click **Connect**. Metrico asks Bosta whether the key works before saving it.
6. Metrico then shows a webhook URL and a header name and value. In Bosta, add that URL as the webhook and set the custom authorisation header to the given name and value. Bosta's own state updates then flow in. Metrico cannot register the webhook for you: no API for it is documented.

Metrico never asks for a Bosta email or password, and never needs more than Read Only. Disconnect removes the key.

## Endpoints

| Method and path | Who | Purpose |
|---|---|---|
| `GET /v1/stores/:storeId/integrations/bosta/status` | store member | Connected state, webhook URL, last sync. Never returns the key or the secret. |
| `POST .../bosta/connect` `{ apiKey }` | OWNER/ADMIN | Stores the key encrypted, issues the webhook URL and secret, returns them once. Reconnect replaces both. |
| `POST .../bosta/webhook/rotate` | OWNER/ADMIN | New URL and secret; the old pair stops working at once. |
| `POST .../bosta/disconnect` | OWNER/ADMIN | Status `DISCONNECTED`; key, secret and URL token erased. Shipments and history stay. Works even when the flag is off. |
| `POST /v1/integrations/bosta/webhooks/:token` | Bosta | Public receiver. |

All store routes are hidden (404) unless the `bosta-integration` flag is on for the store. `connect` first makes one Read Only GET (`GET {base}/pickups`) and saves nothing unless Bosta accepts the key: 401 → "key not accepted", 403 → "needs Read Only permission", 429/5xx/network → "try again", anything else → "unexpected answer". The base URL is `BOSTA_API_BASE_URL` (default `https://app.bosta.co/api/v2`, HTTPS enforced). `POST .../bosta/sync` (OWNER/ADMIN, 6 per hour) runs the reconciliation below on demand. A key Bosta later rejects flips the connection to `REAUTH_REQUIRED` (webhooks keep working, they do not use the key).

## Receiver rules

- **Authentication:** path token (192-bit random, unique per connection) plus a shared secret in the `x-metrico-webhook-key` header, compared in constant time. Bosta documents no signature, event id or retry policy, so these are the only controls available. Unknown token → 404, wrong or missing secret → 401, body that is not a status change → 400.
- **Dedupe (SHP-09):** the delivery id is a hash of connection, shipment id, state and timestamp. A replay is stored once and applied once.
- **Inbox first:** the delivery is stored in `WebhookDelivery` (provider `BOSTA`) before it is applied, so it is not lost if applying fails. Applying runs immediately; a failed delivery is retried with backoff (5 attempts) by a sweep that the daily retention worker runs, because the worker signal trigger has no BOSTA task. Retries after a failure are therefore not instant.
- **Order (SHP-11):** a notification changes the current status only if its `timeStamp` is not older than the one already applied. Older ones still go into history. `timeStamp` is milliseconds in Bosta's example; a value below 1e11 is read as seconds.
- **Mapping (SHP-10):** the (type, state) pair is mapped using the table in `COURIER_DATA_CONTRACT.md`. An unknown pair, an unknown type or a missing type is never guessed: unknown pair → status `UNKNOWN`; missing type → the current status is kept. State 104 (archived) keeps the current status.
- **Privacy:** the body is parsed loosely but only the documented fields are stored (inbox and `raw`). Receiver name, phone and address are dropped before storage.
- **Atomic:** shipment row and history event are written in one transaction; the history key makes a replay add nothing.

## Read endpoints: what is and is not known

| Call | Evidence | Used for |
|---|---|---|
| `Authorization: <key>`, no `Bearer` | Docs ("Get Your API Key"); also the official Node/Python SDKs | every request |
| Read Only key = `GET` endpoints only | Docs | why Metrico only does GETs |
| `GET /pickups` | Docs name "Returns a list of pickup requests" as a Read Only example; Staging: answers 401 without a key (route exists) | key validation. Response body not interpreted |
| `GET /deliveries/business/{id}` | Docs name "Business view delivery"; Staging: 401 without a key (route exists) | re-reading one known shipment. **Response schema Unconfirmed**: parsed tolerantly (state as number or `{code}`, type as string or code, optional fields) |
| `GET /deliveries` (list) | SDK: exists on API v0/v1. Staging: **404 on v2** | not usable |
| `POST /deliveries/search` | Third-party evidence; Staging: 401 without a key (route exists) | **not used**: it is a POST and Docs say Read Only keys are GET-only. Whether a Read Only key may call it is Unconfirmed |

### What reconciliation can and cannot do
- It re-reads shipments Metrico already knows (created by a webhook) that are still open and silent for 6 hours, in the daily worker or on "Sync now". It repairs a missed webhook; history shows the change as a `POLL` event.
- It **cannot discover shipments Metrico has never heard of**. Bosta's webhook does not fire on creation and there is no GET list route on v2, so **historical import is blocked**. Options once a real key exists: test whether a Read Only key may call `POST /deliveries/search`; or accept a merchant CSV export; or ask Bosta (questions on AHM-206).
- Until then a shipment first appears when its first state change reaches the webhook.

## Webhook setup: can it be simpler?
Not verified. Bosta documents webhook configuration only in the Business Dashboard (URL plus an optional custom authorisation header). No webhook-registration API is documented, so Metrico shows the URL and header and the merchant pastes them once. The header is a shared secret, **not** a signature: it proves the sender knows the value, nothing about the body, and Bosta documents no event id or retry policy. That is why the URL token is also random per connection, secrets are rotatable, and deliveries are deduplicated by content.

## Replacing the API key with OAuth later
Requests are authenticated through the `BostaAuth` interface (`bosta.auth.ts`); `apiKeyAuth` is the only implementation. OAuth would add another implementation and its own connect/refresh step. Shipments, matching, sync and analytics only see `BostaAuth`.

## Still not built, and why

| Item | Blocked on |
|---|---|
| Historical import and discovery of unseen shipments | No confirmed GET list route (above) |
| Webhook retry behaviour | Not documented |
| Fees, COD settlement, currency | Not in the webhook body; read-endpoint schema Unconfirmed. `currencyCode` stays empty rather than assumed |
| OAuth / partner access | Bosta partnership approval |
| Everything above verified live | A real Bosta account (AHM-204) |

Questions for Bosta support are recorded on AHM-206.
