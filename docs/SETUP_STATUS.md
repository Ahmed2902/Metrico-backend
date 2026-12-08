# First-run setup status (AHM-238)

`GET /v1/stores/:storeId/setup` tells Home which setup steps a store has done. Each step is computed from the store's real data on
every call; nothing is cached or guessed. Any member can read it.

## Response

```json
{ "complete": false, "outstanding": ["shipping_source"], "steps": [
  { "id": "payment_fees", "title": "...", "description": "...", "required": true, "skippable": true,
    "target": "settings.payment-fees", "status": "TODO", "reason": "1 of 2 gateways have no fee rule, so their fees are Unknown.",
    "progress": { "have": 1, "total": 2 } } ] }
```

`status`: **DONE**, **TODO** (the merchant has something to do), **WAITING** (cannot be judged yet; `reason` says what for, for
example "No orders in the last 30 days") or **SKIPPED**. A step that cannot be judged is never reported as done or as 0%.
`target` is a stable key the frontend maps to a screen. `complete` is true when every required step is DONE or SKIPPED; Home hides
the checklist then.

## Steps

| id | Required | Done when |
| --- | --- | --- |
| `first_sync` | yes, cannot be skipped | Shopify is connected and a sync has finished (or the connection has a last-synced time) |
| `shipping_source` | yes | the merchant has saved a shipping cost source (until then the Shopify shipping charge is assumed) |
| `payment_fees` | yes | every gateway seen on orders in the last 90 days has a fee rule, or is Shopify Payments (actual fees). Waits for the first sync and for at least one order |
| `cost_coverage` | yes | known product cost for at least 80% of units sold in the last 30 days (`COVERAGE_THRESHOLD`). Waits when there were no orders |
| `brain_basics` | yes | the Business Brain sections `GOALS` and `BRAND_VOICE` have been written |
| `ad_platform` | yes | at least one ad connection is active (Meta, TikTok or Google Ads) |
| `courier` | no | at least one courier connection is active |
| `ai_client` | yes | at least one AI client holds a token that is neither revoked nor expired |

## Skipping

`POST /setup/steps/:step/skip` and `DELETE /setup/steps/:step/skip` (Owner and Admin, `editSettings`). A skip is stored per store. A
skipped step counts as done for `complete`, but if the step later becomes DONE on its own it shows DONE. The first sync cannot be
skipped.

## Notes

- The product-cost check reads up to the coverage limit of recent orders, so call this on Home only while the checklist is showing.
- The thresholds (80%, 90 days, 30 days) and the Brain basics are constants at the top of `setup-status.service.ts`.
- Migration `20261231000000_setup_step_skips` adds one table, with row-level security as every table needs.
