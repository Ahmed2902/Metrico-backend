# Product profit and margin (AHM-267)

Each product row on the Products list, the product page, the leaderboard and the MCP `product_leaderboard` surface carries the same figures. They come from one read of the canonical per-line economics (AHM-241), the same lines the Money statement adds up.

| Field | What it is | Unknown when |
| --- | --- | --- |
| `soldUnits`, `refundedUnits`, `netUnits`, `orderCount` | Units and orders in the window | never |
| `productRevenue`, `refunds`, `netProductRevenue` | Revenue after discounts, less refunds | switch `order-discount-net` off: never; when a line's revenue is Unknown the display estimate is shown, but it never feeds a profit. Switch on: all three are `null` when a line cannot be read |
| `cogs`, `costCoverage` | Product cost, and the share of sold units that have a cost | any sold unit has no cost, or a line has no row yet |
| `contributionBeforeAds` | `netProductRevenue - cogs` | cost or revenue is Unknown |
| `marginPct` | `contributionBeforeAds / netProductRevenue`, as a percent, 2 decimals | the contribution is Unknown, or net revenue is 0 |
| `unknownRevenueLines` | Lines that cannot be read. Always 0 with the switch off | never |
| `recalculating` | A line waits for its stored row. Also once for the whole answer | never |
| `unknownReasons` | One code per `null` amount above: `RECALCULATING`, `UNREADABLE_LINES` or `MISSING_COST`, the first that applies. `{}` when there are none, and for a product that sold nothing | never |

Paid ad spend mapped to a product, and the contribution after it, come from Product × Ads (`/analytics/product-ads/unified`). Shared or unmapped spend is labelled there and is never divided across products.

The leaderboard's `totals` also holds `netProductRevenue`, `reason`, `unknownRevenueLines` and `recalculating` over every product of the filter, not only the rows sent. What the switch does is in [ORDER_DISCOUNTS.md](ORDER_DISCOUNTS.md).

## Rules

- **Unknown stays Unknown.** A missing cost gives `cogs`, `contributionBeforeAds` and `marginPct` of `null`. It never shows 0. A real break-even product has a margin of exactly 0, and a product that loses money has a negative margin.
- **One definition.** `productMarginPct` in `analytics-core/metrics/product-contribution.ts` is the only place the margin is worked out.
- **Margin is not a change.** The period-over-period `change` block does not include `marginPct`, because a percent change of a percent is misleading.
- **Refused orders.** Product profit counts the orders customers placed, also with a courier (docs/COURIER_PROFIT.md).
- **Viewers see no money.** `marginPct`, `contributionBeforeAds` and the other money fields are `null` for a Viewer through the existing response scrub. A Viewer may only sort the leaderboard by revenue, since the order of products by profit is itself money information (HTTP answers 403, the MCP tool refuses).

## Sorting and the lowest-margin list

`GET /analytics/products/leaderboard?sort=` takes `REVENUE` (default), `CONTRIBUTION`, `MARGIN_LOW` or `MARGIN_HIGH`. It ranks every product with activity in the window, not one page. Products with an Unknown figure come last whichever way it is sorted, and `ranking.unknownMarginProducts` says how many there are. `sort=MARGIN_LOW` with a small `limit` is the lowest-margin list for Home. The MCP tool `metrico_get_commerce` with `surface=product_leaderboard` takes the same `sort`.

The paginated `/analytics/products` list is ordered by the catalogue, so profit and margin sorting use the leaderboard.
