# Bosta connection (API key + webhooks)

Status: API-key connection, key validation, webhook ingestion and by-id reconciliation are implemented (AHM-206/207). First run on a real account: 2027-01-02, a key, the history import and the fee read, over two delivered parcels from 2023. No webhook and no other status has been seen live yet (AHM-204). Each Bosta fact below is labelled **Docs** (official page), **SDK** (official Bosta SDK source), **Staging** (observed unauthenticated behaviour of Bosta's staging host) or **Unconfirmed**. OAuth and partner access are not available: Bosta documents only a merchant-created API key. When Bosta grants partner access, only the connect step changes; the webhook receiver, shipment model and mapping stay.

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
| `POST .../bosta/history-import` `{ months? }` | OWNER/ADMIN | Starts or continues reading past shipments (below). 6 per hour. Returns `{ historyImport }` progress. |
| `PUT .../bosta/fees` | who may edit costs | What the merchant reads once from a Bosta invoice (Fees, below). Returns the status. |
| `POST .../bosta/disconnect` | OWNER/ADMIN | Status `DISCONNECTED`; key, secret and URL token erased. Shipments and history stay. |
| `POST /v1/integrations/bosta/webhooks/:token` | Bosta | Public receiver. |

Bosta is open to every store, like the other integrations (no store flag). `connect` first makes one Read Only GET (`GET {base}/pickup-locations`; when that answers 400, 403 or 404, `GET {base}/pickups?page=1&limit=1`, where `page` is required) and saves nothing unless Bosta accepts the key: 401 → "key not accepted", 403 or 401 with error code 1007 → "needs Read Only permission", 429/5xx/network → "try again", anything else → "unexpected answer" with the HTTP status. The kind and the status are logged. The base URL is `BOSTA_API_BASE_URL` (default `https://app.bosta.co/api/v2`, HTTPS enforced). `POST .../bosta/sync` (OWNER/ADMIN, 6 per hour) runs the reconciliation below on demand. A key Bosta later rejects flips the connection to `REAUTH_REQUIRED` (webhooks keep working, they do not use the key).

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
| `GET /pickup-locations`, `GET /pickups?page=` | Docs (`api.yaml`; `page` is required on `/pickups`), both named as Read Only examples. Live host: every wrong key gets 401, code 1028, before the parameters are looked at | key validation. Response body not interpreted |
| `GET /deliveries/business/{trackingNumber}` | Docs (`docs.bosta.co/api/api.yaml`, "Business view delivery"), with an example answer | re-reading one known shipment, and its fee (`shipmentFees`). Parsed tolerantly (state as number or `{code}`, type as string or code, optional fields). Not tried on a real account |
| `GET /deliveries` (list) | SDK: exists on API v0/v1. Staging: **404 on v2** | not usable |
| `POST /deliveries/search` | Third-party evidence; Staging: 401 without a key (route exists) | the history import (AHM-207). It is a POST and Docs say Read Only keys are GET-only, but it **worked on a real account on 2027-01-02** (the key's access level was not recorded). Its date filter did not hold: parcels from 2023 came back for a 12-month window. It changes nothing at Bosta. If Bosta refuses it (403/404) the import says `UNSUPPORTED` |

### What reconciliation can and cannot do
- It re-reads shipments Metrico already knows (created by a webhook) that are still open and silent for 6 hours, in the hourly worker (`courierSync`) or on "Sync now". It repairs a missed webhook; history shows the change as a `POLL` event.
- It **cannot discover shipments Metrico has never heard of**. Bosta's webhook does not fire on creation and there is no GET list route on v2. Past shipments come from the history import below.

## Fees
A webhook carries no fee, so Metrico reads every parcel once more after it ended (`DELIVERED`, `DELIVERY_FAILED`, `RETURNED`), newest first, up to 300 per store and hour.

- `shipmentFees` is saved as `shippingFeeAmount`. `feeFinal` says it was read after the parcel ended; a new status sets it back to false. A fee of an open parcel is kept as not final, and 0 on an open parcel is not a price.
- No fee in the answer: asked again once a day for 14 days after the parcel ended, then not any more. The fee stays Unknown, never 0. A parcel that ended before that is asked for once.
- An answer about another parcel than the one asked for is refused.
- Bosta does not say these, so the merchant does, once (`PUT .../bosta/fees`, `{ vat, vatPercent, codFeeIncluded, currencyCode }`, null = not said):
  - `vat`: `NONE`, `INSIDE` the fee or `ON_TOP` of it, with `vatPercent`. The fee is stored as Bosta gave it; the VAT is worked out (docs/VAT.md).
  - `codFeeIncluded`: true when the cash collection fee is part of the shipping fee. The collection fee of a parcel is then 0. Otherwise it is Unknown, and the merchant's rule for the payment method counts (docs/PAYMENT_FEES.md).
  - `currencyCode`: `EGP` or `SAR`. Left out: the store currency when it is one of the two, the countries Bosta works in. Otherwise Unknown.
- `GET .../status` has them under `fees`, with the number of finished parcels with and without a fee.
- Shipping counts in profit from these fees when the shipping cost source is the courier (docs/PROFIT_AND_LOSS.md).
- Also saved per parcel: `deliveryAttempts`, `providerCreatedAt`, `providerUpdatedAt`.

## History import (AHM-207)
Reads past shipments through `POST /deliveries/search` (Unconfirmed, see above), 50 per page, newest window first by Bosta's own order. Worked on one real account on 2027-01-02.

- **Start:** connecting for the first time starts a 12 month import. "Import history" (`POST .../history-import`, `months` 1 to 36) starts or continues one. The merchant's call reads 5 pages so progress is visible; the hourly worker reads up to 40 pages per connection after that.
- **Progress** is stored in `CourierConnection.settings.historyImport` (no migration) and returned as `historyImport` on `GET .../status`: `kind` (`HISTORY` first backfill, `GAP` catching up), `status`, `from`, `to`, `imported`, `skipped`, `pages`, `startedAt`, `completedAt`, `pausedUntil`, `pauseReason`. `status` is one of `RUNNING`, `PAUSED` (`BUDGET` or `PROVIDER`), `COMPLETED`, `UNSUPPORTED`, `FAILED`, `STOPPED`.
- **Resumable:** the page number is saved after every page, so a restart continues where it stopped and never rereads a saved page. A shipment already known is updated in place, so an import can not create a duplicate shipment or history event (history events are marked `IMPORT`). One lease per connection stops two workers reading the same pages.
- **Budget:** every page is checked against the daily Bosta provider budget first. When it is spent the import is `PAUSED` with `pauseReason: BUDGET` and resumes after the reset; that is a wait, not a failure.
- **Errors:** key rejected → the key is checked once more on a plain read. Still good: only the search is refused, `UNSUPPORTED`. Not good: `STOPPED` and the connection needs a new key. 403/404 on the search → `UNSUPPORTED` (never shown as complete). 429/5xx → `PAUSED` 15 minutes. Anything else → `PAUSED` 30 minutes, `FAILED` on the third in a row.
- **Away from Bosta:** disconnecting stops a running import but keeps its place. Reconnecting resumes it, and if the last sync was more than an hour earlier it then reads a `GAP` window from one day before that sync to now. A reconnect while an import runs only queues the gap.
- **Paging:** Bosta documents neither the page nor the date fields of the search. When a full page comes back twice, the import stops as `UNSUPPORTED` with what it read; it never says complete.
- **Honest limits:** a shipment with no readable state is skipped and counted, never invented; a very large history takes several hours; the request body and response shape are guesses until a real account confirms them.

## Webhook setup: can it be simpler?
Not verified. Bosta documents webhook configuration only in the Business Dashboard (URL plus an optional custom authorisation header). No webhook-registration API is documented, so Metrico shows the URL and header and the merchant pastes them once. The header is a shared secret, **not** a signature: it proves the sender knows the value, nothing about the body, and Bosta documents no event id or retry policy. That is why the URL token is also random per connection, secrets are rotatable, and deliveries are deduplicated by content.

## Replacing the API key with OAuth later
Requests are authenticated through the `BostaAuth` interface (`bosta.auth.ts`); `apiKeyAuth` is the only implementation. OAuth would add another implementation and its own connect/refresh step. Shipments, matching, sync and analytics only see `BostaAuth`.

## Still not built, and why

| Item | Blocked on |
|---|---|
| Historical import running against Bosta | A real key to confirm the search request and response (built, mocked: AHM-207) |
| Webhook retry behaviour | Not documented |
| Which parcels a Bosta payout to the bank covers | No documented endpoint. `GET /businesses/{id}/transactions` gives one unpaid total only |
| OAuth / partner access | Bosta partnership approval |
| Everything above verified live | A real Bosta account (AHM-204) |

Questions for Bosta support are recorded on AHM-206.
