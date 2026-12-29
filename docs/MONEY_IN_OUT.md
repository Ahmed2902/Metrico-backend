# Money in & out (AHM-184, 04.6)

`GET /v1/stores/:storeId/business-performance/money?from&to&days&groupBy=day|week|month&compare=true|false&compareWith=previous|year`

`compareWith` (also on the business overview, `cost-per-order` and `customers`) says what the period is compared with: `previous` (left out: the days just before it) or `year` (the same
dates one year earlier; 29 February becomes the 28th). When the store's first known order is later than the first of those dates, there is no comparison: it is null, and `dataQuality` has
`COMPARISON_NOT_COVERED`. Sales Metrico never read are not zero sales. Other reads always use the days just before.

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
  in net profit. Weeks run Sunday to Saturday (TZ-04). A bucket is clipped to the requested range.
- **Revenue** is product lines after discounts, ex-tax (see AHM-183: REV-07 is an open decision). Customer-paid shipping is
  its own line. Tax is not revenue.
- **Excluded orders**: cancelled, test, and orders in another currency. They are counted under `orders` and `dataQuality`
  and left out of every amount. Nothing is converted.
- **Ad spend** comes from the same canonical daily metrics and the same account scope as the Ads API, one level per
  provider, so the totals match. An account in another currency counts at the exchange rate of each day; a day without a rate is unknown for that channel. With no
  ad channel connected, ad spend is a known zero with the note `NO_AD_CHANNEL_CONNECTED`. If the plan needs an ad channel
  chosen first, ad spend is Unknown (`AD_SPEND_UNAVAILABLE`).
  With the store flag `ad-spend-freshness` (on for every store since 2026-12-25; a store can be switched off) a day an ad account was not read for is not a day without spend:
  - Read at most 3 full days late: the numbers stay, and `dataQuality` says up to which day spend is known (`AD_SPEND_NOT_READ_YET`, with `provider` and `date`). Show that beside net profit.
  - Later than that, or never: that channel's days since are Unknown, so ad spend is `PARTIAL` and net profit Unknown (`AD_SPEND_STOPPED`).
  - Before the first import: that channel's days are Unknown too (`AD_SPEND_NOT_KNOWN_BEFORE`, with the first day known in `date`). So a month or a comparison from before the merchant connected ads has no net profit, and no "ad spend rose". Every channel's first import reads 365 days; the first day known is the earliest of the first spend on record and how far back the succeeded runs reached.
  - Disconnected: the spend it had stays counted, and nothing more is expected (`AD_CHANNEL_DISCONNECTED`, with the last day read; the day of disconnecting is not stored). That is the spend of every account the channel had, also one the merchant had deselected before: no stored date tells those apart.
  - A period that ends before the last read never changes. No channel ever connected is a known 0.
  - `adChannels` gives `{ provider, state, knownThrough, knownFrom }` per channel, null with the flag off. The Ads overview (`GET /ads/overview`) and the analytics overview use the same step (`readAdSpend` in `advertising`), so their spend is the Money line. The Ads board (`GET /ads/board`) reads its own facts and follows the same rule: a period with unread days of a stopped channel is Unknown with a known part. The Ads overview carries the same codes in `dataQuality.items`. Stored overview answers get a new key when a channel stops, because no source data changes then. Month pace adds, for a full day not read yet, only what the unread channel misses of its own pace, and says so in `adSpendKnownThrough`.
  - The last read is the start of the last succeeded insights run for Meta and TikTok, and the last fully succeeded sync for Google Ads, which writes the daily spend in the same run.
- **Fixed costs and one-offs** use the operating-cost spread (whole cents, exact over a month). A charge that could not be
  converted to the store currency makes the line `PARTIAL`.
- **Expenses** (store flag `expenses`, `docs/EXPENSES.md`) are in the same two lines, each payment over the days it covers. `total.expenses` and
  `comparison.total.expenses` then give `byGroup` and `byDepartment`; each list adds up exactly to `fixedCosts` + `oneOffExpenses`. Cash-only
  payments are in neither. A flag that cannot be read fails the read instead of showing a higher profit.
- **Recompute respects effective dates.** Every resolver picks the cost version in force on the order date, so a change today
  does not move earlier orders.
- **Comparison**: the previous period of the same length, with `changes` (absolute and percent) per main line. A change is
  `null` when either side is not fully known.

## Without courier and with courier

`courier.connected` and `courier.mode` say which mode applies. Without a courier: revenue is assumed at order creation,
shipping cost comes from the source the merchant chose, and `refusedOrderLosses` says "Connect a courier to see this."
With a courier connected a sale counts when the courier delivers it (`COURIER_CONFIRMED`, docs/COURIER_PROFIT.md); asked for with
`basis=ORDER_PLACED` the mode is `COURIER_CONNECTED_OUTCOMES_PENDING`. `courier.lineModes` shows the source each
line used.

## Known simplifications

- Per-unit custom cost items use the net current quantity, while unit COGS reverses only for confirmed restocks.
- `shippingCharged` is Shopify's shipping of the order as it is now, so refunded shipping is already off.
- `VAT_IN_SALES` (warning, with `count`): the prices of these orders have VAT in them and Metrico does not take it out for this store yet
  (docs/SALES_WITHOUT_TAX.md), so sales and profit still hold it. The message says how much. The profit statement has the same as a note on
  gross sales and net profit, with `amount`.
- `COMPARISON_PARTLY_COVERED` (with `date`): the first known order is more than two days after the start of the period this one is compared
  with, so a rise can look bigger than it is.
- The month projection (`/month-pace`) is what happened so far, plus the average of the completed days for the days still to come and for the
  part of today that is left.
- A statement reads at most 20,000 orders; beyond that `dataQuality` has `ORDERS_TRUNCATED`.
- Exchanges have no database source yet (see `docs/RETURNS_AND_NET_REVENUE.md`).

## Verification

- Implemented and tested: the statement builder (13 tests including a 200-run property test), the service against a real
  database, the route.
- Needs real-account verification: that live Shopify and ad-provider data produce the same line values.

## When revenue counts: `basis` (AHM-273)

`?basis=ORDER_PLACED|DELIVERED`. Left out, it is `DELIVERED` with a courier connected and `ORDER_PLACED` without one (docs/COURIER_PROFIT.md). The response always carries `revenueBasis` (`applied`, `available`, `unavailableReasons`, `pendingDelivery`, `deliveredBy`, `counted`, `lookbackDays`).

- **`DELIVERED`.** An order counts on the day the parcel was delivered. With a courier that day is courier-confirmed. Without one, Shopify "fulfilled" stands in as Assumed delivery and the order keeps the day it was placed, because Shopify fulfilment dates are not stored. `deliveredBy` says `COURIER_CONFIRMED`, `MIXED` or `ASSUMED`. Orders placed up to 365 days before the range are counted when delivered in it.
- **Not delivered yet** is not revenue. Orders placed in the range that are still moving, or not fulfilled, are in `revenueBasis.pendingDelivery` (`orders`, known `netRevenue`, `unknownOrders`). It is never 0 when unknown.
- **A parcel that never reached the customer** (came back, failed, cancelled) earns no revenue and carries no product cost, because the goods came back and damage is the return loss. Its shipping, fees and other costs are real and stay, dated with the day the courier closed it.
- **Every money line of an order follows the delivery day** (cost of goods, shipping, payment fees, other costs), so contribution stays consistent. Ad spend stays on the day it was spent. Return loss stays on the day it was confirmed.
- A delivery the courier confirmed without a date is counted on the day the order was placed and shows up in `dataQuality` as `DELIVERY_DATE_MISSING`.

The MCP tool `metrico_get_money_summary` takes `basis` (`ORDER_PLACED` or `DELIVERED`). Left out, it counts as the screens do.

## Money flow: real money by stage

Ahmed, 2026-12-12: no assumed payout delay. The old `CASH_PAID_OUT` basis (every delivered order counted as paid out 3 days after delivery) is removed. Instead the response carries `moneyFlow`, the period's real money by stage, each from its own source and on the day that source reports it:

1. `SHOPIFY_SALES`: the statement's net revenue (Shopify).
2. `AFTER_COSTS`: the statement's net profit, after product cost and every other cost.
3. `COURIER_CASH`: cash on delivery Bosta collected on parcels delivered in the period, minus the shipping and COD fees Bosta charged on parcels it closed in the period (delivered or returned).
4. `GATEWAY_CASH`: payments Paymob or Kashier report as paid in the period, minus their fees.

`moneyFlow.received` adds the Bosta and gateway stages that are connected. A source that is not connected is `NOT_CONNECTED`, never 0. A shipment without an amount or fee, or a payment without a fee, makes its stage `PARTIAL` (amount null, `knownAmount` the known part) and is counted in `moneyFlow.courier` or `moneyFlow.gateways`. Amounts in another currency are left out and counted. The stages are separate readings, not one subtraction: Bosta's cash covers only cash-on-delivery parcels and the gateways only card payments. Kashier amounts are stored as the gateway sends them; whether they are pounds or piastres is still to be confirmed on a live account.

**Payout delays the merchant types in** (the owner, December 2026): the cash forecast uses the number of days the merchant enters for cash on delivery and for card payments (`docs/CASH_FORECAST.md`). This does not change the decision above: Metrico itself never assumes a delay, an empty one leaves the line unknown, and the delays are used in that forecast only. Money in & out and `moneyFlow` never read them.

## Cost per delivered order (AHM-274)

`GET /v1/stores/:storeId/business-performance/cost-per-order?from&to&days&compare` and the MCP tool `metrico_get_cost_per_delivered_order`. Viewers cannot read it.

`(shipping + courier COD fee + packaging and other fulfilment costs + return loss) / delivered orders`, for orders created in the range. Packaging is custom costs filed as Shipping or Operations (any charge basis). Return loss is dated with the order here; Money dates it by the day it was confirmed. Shipping, COD fee and packaging agree with the Money statement for the same window. Each component is `KNOWN` or `PARTIAL` with how many orders are Unknown; a `PARTIAL` total has `value: null` and a `knownValue` for what is known. No delivered orders is `NO_DELIVERED_ORDERS`, never 0. A fee the courier reported (the COD fee) counts as an actual payment fee in Money, not Unknown.
