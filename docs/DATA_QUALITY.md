# Central Data Quality (AHM-220)

`GET /v1/stores/:storeId/data-quality?days=30` (any store member, active subscription; MCP `metrico_get_data_quality`)
returns one list of everything that makes the store's numbers less trustworthy, most serious first.

```
{ range, courierMode, overallScore|null, areas[], items[], counts{critical,warning,info} }
item  = { id, area, code, severity INFO|WARNING|CRITICAL, title, message, count|null, unit, moneyAffected|null, fix{label,path}|null }
areas = [{ area, state AVAILABLE|UNAVAILABLE, reason|null, score 0-100|null, items }]
```

`moneyAffected` is `null` (Unknown) unless the amount really is known; it is never 0 as a stand-in.

## Sources

| Area | Source | Items |
| --- | --- | --- |
| COSTS | cost coverage (units with a COGS) | `COGS_MISSING` (INFO at 90%+, WARNING under 90%, CRITICAL under 50% of units costed) |
| PAYMENT_FEES | payment fee summary | `GATEWAY_WITHOUT_FEE_RULE`, `ORDER_GATEWAY_UNKNOWN` (WARNING), `SHOPIFY_PAYMENTS_FEES_ESTIMATED` (INFO) |
| SHIPPING | shipping cost summary | `COURIER_SHIPMENT_NOT_LINKED`, `COURIER_FEE_MISSING`, `COURIER_FEE_CURRENCY_UNKNOWN` (WARNING) |
| SYNC | sync health and the daily data budget | `STALE`, `BUDGET_PAUSED` (WARNING), `NEVER_SYNCED`, `NOT_ACTIVE` (CRITICAL), per provider |
| FX | ad account currencies vs the store currency | `FX_RATE_UNAVAILABLE` when no rate was stored in the last 14 days |
| ADVERTISING | connected providers | `GOOGLE_ADS_NO_VIDEO_HOOK_HOLD` (INFO) |
| DELIVERY | courier mode and courier health (AHM-212) | with Bosta: the drift items; without: one INFO `DELIVERY_NEEDS_COURIER` |
| REGIONS | orders with no region | `UNKNOWN_REGION` (INFO, WARNING from half of orders) |

## Trust score

Per area: start at 100, subtract 40 for each CRITICAL item and 20 for each WARNING item, never below 0. INFO items do
not change the score. An area whose source could not be read has `state: 'UNAVAILABLE'`, a reason, and no score; it is
never shown as clean. `overallScore` is the plain mean of the areas that have a score, rounded, or `null` when none do.
