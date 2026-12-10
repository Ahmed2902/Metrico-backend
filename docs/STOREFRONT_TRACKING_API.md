# Storefront funnel, sessions and first-party attribution (AHM-236)

What the Metrico Pixel observed on the storefront. Read-only. The routes under `/v1/stores/:storeId/tracking` and the MCP tool `metrico_get_tracking` return the same numbers from one service (`src/modules/storefront`). Nothing here is provider attribution and nothing is causal: it shows where the funnel changes, not why. `contractVersion` is `"1"`.

All routes need a signed-in member of the store and an active subscription. Dates are the store's local days.

## `GET /funnel`

Query: `days` (1 to 365, default 30) or `from` and `to` together; `excludeToday=true` ends the period yesterday, so today's visits (which have not had time to buy) do not look like a drop-off.

Returns `totals`, `byDay` (one entry per day, silent days as zeros) and `bySource`. Each has the seven stages, counted once per session: `sessions`, `productViewSessions`, `addToCartSessions`, `cartViewSessions`, `checkoutStartedSessions`, `checkoutCompletedSessions`, `purchaseSessions`, plus `rates` (each a share of the stage before, `null` when that stage is empty, never 0).

- A session's **source** is its first touch. Labels: Meta ads, TikTok ads, Google Ads (Beta) for paid Google, plus organic and direct channels. `key` is stable for code, `label` is for display.
- `purchaseSessions` counts only sessions linked to a genuine Shopify order (not test, not cancelled).
- `purchases` reconciles the funnel to Shopify for the same period: `shopifyOrders`, `ordersWithSession`, `ordersWithoutSession` (in Shopify, not in the funnel: no consent to measure, blocked, another sales channel, or placed before the pixel), `funnelPurchases`, `boundaryDifference` (sessions and orders falling on different sides of midnight) and `coverage`.
- `byDevice` is `NOT_CAPTURED`. The pixel does not record the visitor's device, so there is no split, and nothing is estimated. Capturing it needs a pixel change and a migration.

## `GET /sessions` and `GET /sessions/:id`

List query: `days` (1 to 90, default 7) or `from` and `to`; `page`, `limit` (at most 100); `channel`, `provider`, `checkoutCompleted`, `purchased` (true or false). Newest first.

A session has `source`, `landingPath`, `referrerHost`, `counts`, `stages`, `purchase` (`linked`, and the Metrico order id when linked), `durationSeconds`, `touchCount` and `dataQualityFlags`. The detail adds `touches` and `timeline`.

Per touch: acquisition source and basis, UTM fields, `clickIdKinds` (which kinds of click id were present, never the id), and the ad platform's campaign, ad set and ad ids.

## `GET /attribution`

Query: `days` or `from` and `to`; `pathLimit` (1 to 50, default 10).

- `firstParty`: Shopify orders by what the pixel saw before them, from the order attribution evidence (AHM-193), model `LAST_NON_DIRECT` (the latest visit before the order that was not direct or unknown wins). `coverage` is the share of orders that have evidence; `states` splits them into `attributed`, `directOnly`, `noTouches` and `noEvidence`; `sources` gives orders, revenue and share per source.
- `firstParty.paths`: the most common channel sequences. This is a Pro feature (`ADVANCED_ATTRIBUTION`); on other plans `paths.state` is `PLAN_REQUIRED` and `items` is `null`. The rest of the read is unchanged.
- `platformReported`: what each ad platform reports for itself (from `/ads`), with the first-party credited orders next to it. The two are labelled and never added together. Platform conversions are not Shopify orders.

## Privacy

No personal data and no secret is returned. Sessions are built from a closed list of fields. Never returned: visitor id, browser session id, checkout token, click id values, email, phone, or any full URL. URLs are reduced to a path with the query and fragment removed, and token-like segments (and everything under checkout, order and account paths) masked as `:id`. Referrers are reduced to a host.

## Findings (area CUSTOMERS, category STOREFRONT_FUNNEL)

Registered through `findingsService.registerSource` in `src/workers.ts`.

| Rule | Fires when |
| --- | --- |
| `storefront_checkout_dropoff_spike` | The last 3 days have at least 20 checkouts and their checkout-to-purchase rate is 15 points or more below the previous 14 days (at least 60 checkouts), and under 40% |
| `storefront_source_sessions_no_purchases` | A paid source has 100 or more sessions in the period and none linked to a purchase, while the store had 10 or more purchases |

Both say they are observed behaviour, and both stay quiet where the pixel's data is thin.

## Not done here

`stride_get_storefront` and `stride_get_attribution` are left as they are; aligning or renaming them belongs to project 10.1. Backfilling attribution evidence for orders placed before AHM-193 is not implemented, so those orders count as `noEvidence`.
