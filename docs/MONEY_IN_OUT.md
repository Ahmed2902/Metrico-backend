# Money in & out (AHM-184, 04.6)

`GET /v1/stores/:storeId/business-performance/money?from&to&days&groupBy=day|week|month&compare=true|false`

Members read. It extends the Business Performance read model (same module, same access rules); it does not replace
`GET /business-performance`. It answers: how much came in, what went out, what is left.

## Lines

Revenue: `grossSales`, `discounts`, `refunds`, `netRevenue`, `shippingCharged`.
Costs: `cogs` (unit plus custom COGS lines), `shippingCost`, `paymentFees` (Actual and Estimated), `returnLoss`,
`otherCosts` (by category).
Then: `shippingProfitLoss`, `contributionBeforeAds`, `adSpend` (by channel), `contributionAfterAds`, `fixedCosts`,
`oneOffExpenses`, `netProfit`.

```
netProfit = netRevenue + shippingCharged - cogs - shippingCost - paymentFees - returnLoss - otherCosts
          - adSpend - fixedCosts - oneOffExpenses
```

Every line is `{ amount, knownAmount, state, coverage, sources, notes }`:
- `knownAmount` adds only what is known. `amount` equals it only when the state is `KNOWN`, and is `null` otherwise.
- `state`: `KNOWN`, `PARTIAL` (some inputs missing) or `UNKNOWN` (none known). A missing input is never zero.
- `coverage`: how many inputs were known out of how many (orders, lines or items).
- Derived lines are exact sums of the lines above, in every bucket and in the total. A property test checks this.

## Rules

- **Dating.** Orders are dated by the day they were created, in the store timezone. A refund reduces the day the order was
  placed. Return loss is dated by the day each cost was confirmed; unconfirmed costs show as `pendingAmount` and are not
  in net profit. Weeks start on Monday. A bucket is clipped to the requested range.
- **Revenue** is product lines after discounts, ex-tax (see AHM-183: REV-07 is an open decision). Customer-paid shipping is
  its own line. Tax is not revenue.
- **Excluded orders**: cancelled, test, and orders in another currency. They are counted under `orders` and `dataQuality`
  and left out of every amount. Nothing is converted.
- **Ad spend** comes from the same canonical daily metrics and the same account scope as the Ads API, one level per
  provider, so the totals match. An account in another currency is counted as unknown for that channel, not summed. With no
  ad channel connected, ad spend is a known zero with the note `NO_AD_CHANNEL_CONNECTED`. If the plan needs an ad channel
  chosen first, ad spend is Unknown (`AD_SPEND_UNAVAILABLE`).
- **Fixed costs and one-offs** use the operating-cost spread (whole cents, exact over a month). A charge that could not be
  converted to the store currency makes the line `PARTIAL`.
- **Recompute respects effective dates.** Every resolver picks the cost version in force on the order date, so a change today
  does not move earlier orders.
- **Comparison**: the previous period of the same length, with `changes` (absolute and percent) per main line. A change is
  `null` when either side is not fully known.

## Without courier and with courier

`courier.connected` and `courier.mode` say which mode applies. Without a courier: revenue is assumed at order creation,
shipping cost comes from the source the merchant chose, and `refusedOrderLosses` says "Connect a courier to see this."
With a courier connected, the numbers are still the Shopify-based ones today: courier-confirmed values arrive with
project 08, and the response says so (`COURIER_CONNECTED_OUTCOMES_PENDING`). `courier.lineModes` shows the source each
line used.

## Known simplifications

- Per-unit custom cost items use the net current quantity, while unit COGS reverses only for confirmed restocks.
- Shipping refunds are not netted from `shippingCharged`.
- A statement reads at most 20,000 orders; beyond that `dataQuality` has `ORDERS_TRUNCATED`.
- Exchanges have no database source yet (see `docs/RETURNS_AND_NET_REVENUE.md`).

## Verification

- Implemented and tested: the statement builder (13 tests including a 200-run property test), the service against a real
  database, the route.
- Needs real-account verification: that live Shopify and ad-provider data produce the same line values.

## When revenue counts: `basis` (AHM-273)

`?basis=ORDER_PLACED|DELIVERED|CASH_PAID_OUT`. `ORDER_PLACED` is the default and is what the statement has always done. The response always carries `revenueBasis` (`applied`, `available`, `unavailableReasons`, `pendingDelivery`, `deliveredBy`, `counted`, `lookbackDays`, `assumption`).

- **`DELIVERED`.** An order counts on the day the parcel was delivered. With a courier that day is courier-confirmed. Without one, Shopify "fulfilled" stands in as Assumed delivery and the order keeps the day it was placed, because Shopify fulfilment dates are not stored. `deliveredBy` says `COURIER_CONFIRMED`, `MIXED` or `ASSUMED`. Orders placed up to 60 days before the range are counted when delivered in it.
- **Not delivered yet** is not revenue. Orders placed in the range that are still moving, or not fulfilled, are in `revenueBasis.pendingDelivery` (`orders`, known `netRevenue`, `unknownOrders`). It is never 0 when unknown.
- **A parcel that never reached the customer** (came back, failed, cancelled) earns no revenue and carries no product cost, because the goods came back and damage is the return loss. Its shipping, fees and other costs are real and stay, dated with the day the courier closed it. **This treatment is a product assumption for Ahmed to confirm.**
- **Every money line of an order follows the delivery day** (cost of goods, shipping, payment fees, other costs), so contribution stays consistent. Ad spend stays on the day it was spent. Return loss stays on the day it was confirmed.
- **`CASH_PAID_OUT`** is **Assumed** (AHM-272). Metrico cannot read courier payouts yet (no payout or wallet endpoint could be found in Bosta's public documentation), so it assumes every delivered order's collected cash is transferred `PAYOUT_LAG_DAYS` (3) days after delivery, and dates the order's money on that day. Parcels that came back, failed or were cancelled collected no cash, so they keep their own day. `revenueBasis.assumption` carries the text and the lag, and `basis.orderDate` repeats it, so the number is never read as a confirmed transfer. When Bosta payouts can be read, this basis switches to the real transfer day (AHM-204, AHM-272).
- A delivery the courier confirmed without a date is counted on the day the order was placed and shows up in `dataQuality` as `DELIVERY_DATE_MISSING`.

The MCP tool `metrico_get_money_summary` takes `basis` (`ORDER_PLACED` or `DELIVERED`). Scheduled reports still use `ORDER_PLACED`.

## Cost per delivered order (AHM-274)

`GET /v1/stores/:storeId/business-performance/cost-per-order?from&to&days&compare` and the MCP tool `metrico_get_cost_per_delivered_order`. Viewers cannot read it.

`(shipping + courier COD fee + packaging and other fulfilment costs + return loss) / delivered orders`, for orders created in the range. Packaging is custom costs filed as Shipping or Operations (any charge basis). Return loss is dated with the order here; Money dates it by the day it was confirmed. Shipping, COD fee and packaging agree with the Money statement for the same window. Each component is `KNOWN` or `PARTIAL` with how many orders are Unknown; a `PARTIAL` total has `value: null` and a `knownValue` for what is known. No delivered orders is `NO_DELIVERED_ORDERS`, never 0. A fee the courier reported (the COD fee) counts as an actual payment fee in Money, not Unknown.
