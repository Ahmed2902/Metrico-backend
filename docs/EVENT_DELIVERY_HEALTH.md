# Event delivery health (AHM-235)

"Before blaming the ads, check whether the purchase signal arrived." Read-only. `GET /v1/stores/:storeId/event-delivery` and the MCP tool `metrico_get_event_delivery` return the same numbers from one service (`src/modules/delivery-health`). It reads the existing `conversion-delivery` records; it sends nothing and changes nothing.

## Query

`days` (1 to 90, default 7, ending today in the store's timezone) or `from` and `to` together; `provider` (`ALL`, `META`, `TIKTOK`, `GOOGLE_ADS`); `compare` (default `true`: also reads the period right before, of the same length, into `previous`). `contractVersion` is `"1"`.

## Per platform

`providers[]` has `displayLabel` (Google is always "Google Ads (Beta)"), and:

- `state`: `LIVE`, `SHADOW` (records without sending), `PAUSED`, or `NO_DESTINATION`. Alerts and findings only apply to `LIVE`.
- `purchases`: a cell for purchase events. `accepted` (the platform acknowledged), `failed` with `failedByReason` (reason codes only), `inFlight` (pending, processing, retrying), `skipped` with `skippedByReason` (for example consent), `late` (accepted more than 24 hours after the event), `overdue` (still waiting although the event is over 24 hours old), `finished` (accepted plus failed), `acceptanceRate`, `failureRate`. Rates are `null` when nothing finished, never 0.
- `events`: the same cell for each event type (purchase and funnel events), with `supported` where the platform takes that event. TikTok takes no page views; Google Ads takes purchases only.
- `series`: one point per day, event type and platform that has any record, silent days included as zeros. Days are the store's local days.
- `purchaseGap`: Shopify orders against purchases the platform acknowledged. See below.
- `match`: the share of accepted events that carried each kind of identifier (click id, browser id, email, phone, external id, user agent, IP). Identifier values are never returned.
- `capabilities`: what the platform can report. `deduplicated` on each cell is Unknown.
- `alerts`: `NO_PURCHASES_RECEIVED`, `DELIVERY_FAILURE_RATE`, `CREDENTIAL_RECONNECT_REQUIRED`, `PURCHASES_OVERDUE`.

## The gap check

Counted over non-test, non-cancelled Shopify orders from the current installation inside the period. Each order falls in exactly one bucket per platform, so the buckets add up to `shopifyOrders`:

| Bucket | Meaning |
| --- | --- |
| `accepted` | at least one destination of the platform acknowledged the purchase |
| `waiting` | a delivery is pending or retrying |
| `failed` | a delivery ended dead |
| `excluded` | Metrico chose not to send it (consent, shadow mode and similar rules) |
| `notQueued` | no delivery record at all |

`gapRate` is the share of orders not accepted, whatever the reason. `unexplainedGapRate` is `failed` plus `notQueued`: the part to investigate. Acceptance is not attribution.

## What is Unknown, on purpose

- **Platform match quality** (Meta EMQ and the like): Metrico does not read it. `match` is the factual identifier share, not the platform's rating.
- **Duplicates**: Metrico sends each event once per destination; no platform reports a duplicate count back, so `deduplicated` is `{ state: "UNKNOWN", count: null }`.

## Findings (area DATA_QUALITY, category ATTRIBUTION_HEALTH)

Raised per platform, only when it is `LIVE`, over the last 7 days against the 7 before. Registered through `findingsService.registerSource` in `src/workers.ts`.

| Rule | Fires when |
| --- | --- |
| `delivery_platform_no_purchases` | 5 or more orders, none accepted, and under half of them waiting. Critical at 20 or more orders |
| `delivery_purchase_events_dropped` | accepted purchases fell to 60% or less of the previous period (at least 10 then) while Shopify orders held up by 25 points more |
| `delivery_failure_rate_rising` | 20 or more finished, 5 or more failed, failure rate 10% or more and 5 points above the previous period |
| `delivery_shopify_gap_large` | 20 or more orders and 30% or more failed or never queued, while some were accepted |
| `delivery_events_late` | 10 or more accepted and a fifth or more of them late |

Each finding says it is a delivery record and not attribution.

## Privacy

No customer personal data is returned: no identifier value, order id, order number, error text or address. Hashed identifiers stay in the delivery records; only counts leave.
