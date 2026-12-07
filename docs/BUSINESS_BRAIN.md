# Business Brain (AHM-174, 03.1)

Merchant-written context about the business. The Brain holds what the merchant knows and the data cannot show: brand voice, goals, rules, seasonal events, competitors, advertising policy, customer personas and per-product facts. The Advisor and connected AI clients read it so their advice fits the business. It never holds customer personal data.

Status: **Implemented + tested** (unit, DB and route tests). Nothing here depends on an external provider.

## Endpoints

All under `/v1/stores/:storeId/business-brain`. Any store member can read. Only `OWNER` and `ADMIN` can write. An active subscription is required.

| Method and path | Purpose |
| --- | --- |
| `GET /` | Every section with its value, version, last update and the size limits |
| `GET /:section/history?limit=20` | Past versions of one section, newest first (who, when, new and previous value) |
| `PUT /:section` | Replace one section. Body: `{ "value": {...}, "expectedVersion": 3 }` |

Section slugs: `brand-voice`, `goals`, `rules`, `notes`, `seasonality`, `competitors`, `ad-policy`, `personas`, `product-facts`.

A section that was never saved reads as its empty value at version `0`.

## Sections

| Section | Shape | Limits |
| --- | --- | --- |
| `brand-voice` | `{ voice, tone }` | 1500 / 600 characters |
| `goals` | `{ targetMarginPercent, targetCostPerOrder, targetRoas, monthlyRevenueTarget }`, each a number or `null` | margin 0 to 100 |
| `rules` | `{ items: [{ id, text }] }` | 50 items, 300 characters each |
| `notes` | `{ items: [{ id, text }]}`. Read adds `authorUserId`, `authorName`, `createdAt` | 100 items, 1000 characters each |
| `seasonality` | `{ items: [{ id, name, startDate, endDate, expectedEffect }] }`, dates `YYYY-MM-DD` | 24 items, end not before start |
| `competitors` | `{ items: [{ id, name, website?, positioning LOWER/SIMILAR/HIGHER, note }] }` | 20 items, http(s) links only |
| `ad-policy` | `{ approvedClaims: string[], bannedWords: string[] }` | 50 claims, 100 words |
| `personas` | `{ items: [{ id, name, description }] }` | 12 items. Email addresses and phone numbers are refused |
| `product-facts` | `{ items: [{ id, productId, hero, facts }] }` | 100 items, one per product, product must be in this store |

The response of `GET /` includes the limits so the frontend does not hard-code them.

## Behaviour

- **Replace, not patch.** `PUT` sends the whole section. Items keep their ids when the client sends the id back. New items get an id from the server.
- **Optimistic version check.** Send `expectedVersion` (the version the editor loaded). If the section has moved on, the answer is `409 BRAIN_VERSION_CONFLICT` and nothing is written. Omit it to overwrite.
- **No-op saves do nothing.** If the new value equals the current one (compared after normalising), the version does not change, no history row is written and the response has `changed: false`.
- **History.** Every real change appends one history row holding the new value, the previous value, who changed it and when.
- **Notes keep their author.** The server stamps author and date on a new note and keeps them on later edits. Stored author fields sent back by a client are ignored.
- **Validation errors** are `400 BRAIN_INVALID_VALUE` with a plain message per field. Unknown fields are refused (except the ignored note author fields).
- **Personal data.** Personas are checked for email addresses and phone numbers. This is a guard against accidents, not a privacy guarantee. The Brain is meant for groups of customers, not people.

## Data and privacy

- Tables `BusinessBrainSection` (current value, one row per store and section) and `BusinessBrainHistory`, both with RLS on and client grants revoked, like every other table.
- The Shopify `shop/redact` purge deletes both tables for the store (tested).
- Values are stored as JSON. Sizes are bounded by the limits above.

## For the frontend

- Load `GET /` once for the whole page. Save one section at a time with `PUT`, sending the version you loaded.
- On `409`, tell the merchant the section changed, reload it, and let them reapply their edit.
- Members who are not owner or admin get `403` on `PUT`. Show the page read only for them.
- Notes can be sent back exactly as read.

## Not included here

- Reading the Brain through MCP resources and tools is AHM-177.
- Feeding the Brain into the Advisor prompt is AHM-178.
