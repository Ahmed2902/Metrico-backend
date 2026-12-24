# Business Performance read API (AHM-118, AHM-119, AHM-120, AHM-86)

`GET /v1/stores/:storeId/business-performance?from=YYYY-MM-DD&to=YYYY-MM-DD` (or `?days=N`, default 30, ending today).

Access: authentication, store membership and an active subscription are always required. The endpoint is always on for every store (the `canonical-finance-read` flag was removed on 2026-12-05). A flag never grants access.

The cash forecast endpoints under the same path (`cash-forecast`, `cash-settings`, `cash-balances`) are described in `docs/CASH_FORECAST.md`.

Methodology (Shopify-only, no courier connected):
- Dates and weeks use the store IANA timezone. `range.timezone` echoes it.
- Facts come from `deriveOrderFacts`: demand counts every genuine, non-test order (including COD, unpaid and cancelled); revenue is Assumed at Shopify order creation.
- `revenue.byState` and `revenue.expected` use only orders in the store currency. Other currencies are counted in `orders.otherCurrency` and never added in.
- Missing amounts are Unknown: counted in `unknownAmountOrders`, never summed as zero.
- `series.event` buckets by the day the revenue state took effect; `series.cohort` buckets by the original order-created day, which never moves.
- `contractVersion` changes only when the response shape or meaning changes.
