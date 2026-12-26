# Audit history and data retention (AHM-228)

## Audit history

Every change that matters to a store writes one row to `AuditEntry`: who did it, what, to which thing, and when. Owners and Admins read it at `GET /v1/stores/:storeId/audit` (capability `viewAudit`). Nobody can write, edit or delete it through the API.

| Part | What it does |
| --- | --- |
| `src/modules/audit/audit.catalogue.ts` | The list of audited actions and the route rules that produce them. The one place to add an action. |
| `audit.middleware.ts` | After a write finishes with a 2xx status, writes the entry the catalogue names for that request. A refused or failed request writes nothing. |
| `audit.service.ts` | `record` (direct writes: a worker, a webhook, an OAuth return), `list`, `catalogue`. |
| `audit.redact.ts` | The filter every `metadata` passes through. |
| `AuditEntry` table | Append-only: a database trigger rejects UPDATE always and DELETE except inside the privacy purge. |

### What is recorded

| Category | Actions |
| --- | --- |
| CONNECTIONS | connected, accounts chosen, disconnected (Shopify, Meta, TikTok, Google Ads, Bosta, pixel), courier webhook replaced, Shopify app uninstalled (system) |
| COSTS | product cost, shipping cost source, payment fee rule, fixed and one-off cost, return inspection and cost, supplier payment terms, stock purchase (its status only, never the supplier, prices or notes), cash forecast settings and balance (never the amount, date or note), expenses, their payments, groups and departments (never a name, amount, date or note), VAT invoices added and removed (never the name, amount or date), closing a month and opening it again (the month only, never the reason), up to which day a courier or payment company has paid (the company and the day) |
| BRAIN | Business Brain section edited |
| TEAM | invited, invitation cancelled, role changed, removed, restored, seats chosen |
| SHIPMENTS | shipment linked or unlinked by hand |
| SHARING | public report link created or revoked, report email scheduled, changed or deleted |
| AI | AI connection revoked |
| BILLING | plan chosen, ad channel chosen, Shopify reported a subscription change (system) |
| SETTINGS | inventory location and planning settings, urgent alert choices and quiet hours |

An entry has: `action`, `category`, actor (`USER` with id and the name they had at the time, or `SYSTEM` for a worker or Shopify webhook), `target` (type and opaque id), a one-line `summary`, small `metadata`, and the time. The name is kept as a copy so the entry still reads correctly after the person is removed.

### What is never stored

`metadata` only gets the few request fields a rule names (`pick`), and then passes the redaction filter, which drops any key that looks like a credential, token, secret, password, signature, raw payload or body, email, phone, address or customer field, caps strings at 200 characters and depth at 3. The Brain text, an invited person's address, a courier key and a customer value are therefore not in the history. The invitation is identified by its id.

A retried request that carries an `Idempotency-Key` header writes its entry once. Direct writes use a stable key too (for example `uninstalled:<delivery id>`).

### Known limits

- Entries come from requests that went through the API and from the listed direct writes. A change made straight in the database writes none.
- Shopify install (first connect) is not yet a listed action; Meta, TikTok, Google Ads and Bosta connections are.
- The `Idempotency-Key` header is optional; a client that never sends it can write a duplicate entry if it repeats a write.

## Retention: what is kept and what is deleted

This table records what the code does today. The tests in `tests/modules/audit/retention.db.test.ts` hold it in place. It sets no new durations.

| Event | Credentials | Commerce history (orders, products, costs) | Ad and courier data | Audit history |
| --- | --- | --- | --- | --- |
| Disconnect an ad platform | Erased. Selections cleared, conversion destinations disabled. | Kept | Kept, no new sync. | Kept |
| Disconnect the courier (Bosta) | Erased, webhook address and secret cleared. | Kept | Shipments and events kept. | Kept |
| Disconnect Shopify | Connection marked DISCONNECTED, pixel disabled, reconciliation stopped. | Kept | Kept | Kept |
| Shopify app uninstalled | Erased, plan marked cancelled, AI refresh tokens revoked. A later reinstall is not undone by an older uninstall event. | Kept | Kept | Kept, plus a SYSTEM entry |
| `customers/redact` | n/a | Customer data on the named orders is redacted (`shopify-privacy-redaction.repository`) | n/a | Kept |
| `shop/redact` | n/a | Deleted with the store | Deleted | Deleted with the store (the purge opens the trigger for this one case) |
| Diagnostic payload copies | n/a | n/a | Deleted after 7 days by the daily maintenance job (`EXTERNAL_PAYLOAD_RETENTION_DAYS`). | n/a |
| Raw pixel events | n/a | n/a | Deleted after the pixel retention window (default 90 days, `PIXEL_RAW_EVENT_RETENTION_DAYS`). | n/a |

## Decisions that are not made yet

The issue says retention periods come only from the approved privacy rules and must not be invented, so these are open and the code does nothing about them:

1. **How long audit entries are kept.** Today: until `shop/redact`. A time limit needs an approved number.
2. **How long a store's data is kept after uninstall** before it is deleted without waiting for Shopify's `shop/redact`. Today: until `shop/redact`.
3. **Whether the audit history can be exported or shown after uninstall.** Not addressed; nothing reads it after uninstall today.
