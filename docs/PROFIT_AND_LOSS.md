# Monthly profit and loss

Contract v1.0 for AHM-325, accepted on 25 December 2026. Built: the calls below, the connected AI, the report template (`docs/REPORTS.md`) and the two pages behind the statement.

One month on one page, from gross sales down to net profit, the way an accountant reads it. It is another view of the Money statement (`docs/MONEY_IN_OUT.md`). There is no second calculation: the lines come from the same statement builder and the same expense reads, and a test proves that every line Money also shows is equal to Money for the same days.

Store flag `profit-and-loss`, on for every store; a store can be switched off. Off: 404 `PROFIT_AND_LOSS_NOT_ENABLED`.

## Calls
All need `viewMoney` and an active plan. Nothing is written.

| Call | What |
| --- | --- |
| `GET /v1/stores/:storeId/business-performance/profit-and-loss?month=2026-03` | The statement. Without `month`: the current month of the store |
| `GET .../profit-and-loss/lines/:key?month=2026-03` | What one line is made of |
| `GET .../profit-and-loss/months?from=2025-10&to=2026-03` | Up to 12 months beside each other, see "Over time" |
| `GET .../profit-and-loss/orders?month=2026-03` | Every order the month counts, see "The orders behind it" |
| `GET /v1/stores/:storeId/exports/profit-and-loss?month=2026-03&format=csv` | The same lines as a file. Needs `exportData` too |
| `GET /v1/stores/:storeId/exports/profit-and-loss-orders?month=2026-03&format=xlsx` | Every order of the month as a file, with the same `show`, `sort` and `direction`. Needs `exportData` too |

A month before the store's first order or after the current one: 400 `PROFIT_AND_LOSS_BAD_MONTH`.

## The lines, always in this order
`+` adds and `-` takes away. Amounts of costs are sent as positive numbers; `sign` says which way they count, so a screen never guesses.

| Section | Key | |
| --- | --- | --- |
| Sales | `grossSales` | + |
| | `discounts` | - |
| | `refunds` | - |
| | `taxInPrices`, only with `sales-without-tax` on | - |
| | **`netSales`** | total |
| Product | `productCosts` | - |
| | **`grossProfit`** | total |
| Orders | `shippingCharged`, what customers paid, without its tax when the tax rule is on | + |
| | `shippingCost` | - |
| | `paymentFees` | - |
| | `returnLosses` | - |
| | `otherOrderCosts` | - |
| | **`profitBeforeAds`** | total |
| Ads | `ads:META`, `ads:TIKTOK`, `ads:GOOGLE_ADS`: a channel that is connected or had spend; `adVat`: "VAT on ad bills", only for a business that does not get VAT back (docs/VAT.md) | - |
| | **`profitAfterAds`** | total |
| Expenses | `expense:<group>`, one line for each group with a cost in the month, the largest first | - |
| | **`netProfit`** | total |
| Outside the profit | `taxCollected`: "All VAT customers paid, shipping included", only with the tax rule on | not counted |
| | `cashOnly`: loan repayments, money the owner took out | not counted |

`profitBeforeAds`, `profitAfterAds` and `netProfit` are Money's `contributionBeforeAds`, `contributionAfterAds` and `netProfit`. `grossProfit` is new: `netSales - productCosts`, from those two lines.

**VAT is taken off once.** Both VAT lines are there only with the tax rule on (`docs/SALES_WITHOUT_TAX.md`).
- `taxInPrices` is only the tax inside **product** prices, after discounts and refunds. It is taken out of sales.
- The tax inside **shipping** is not in that line: `shippingCharged` is already sent without it.
- `taxCollected` is all VAT customers paid, on products and shipping, inside prices or on top. It is information and is never subtracted. When some orders were not read it is Unknown, with the known part and their number.

Example, 14% inside all prices: products 114.00, shipping 57.00, the customer pays 171.00. `grossSales` 114.00, `taxInPrices` 14.00, `netSales` 100.00, `shippingCharged` 50.00, `taxCollected` 21.00. Net sales and shipping are 150.00, and 150.00 + 21.00 = 171.00.

**Expense lines.** With the `expenses` flag on: the merchant's groups, and older fixed and one-off costs under their category. Off: the categories. Older costs that have no group of the merchant have the key `expense:OLDER:<category>` and one fixed label per category, for example "Operations (without a group)". Together they equal Money's `fixedCosts + oneOffExpenses` to the cent. A quarterly or yearly cost counts equal per month, a payment over the days it covers (`docs/EXPENSES.md`).

## One line
```
{
  key, label, section,
  kind: 'LINE' | 'TOTAL' | 'INFO',
  sign: 1 | -1 | 0,              // 0: a total, or outside the profit
  id: string | null,             // expense group or ad channel
  amount: number | null,         // null: not fully known
  knownAmount: number,           // the part that is known
  state: 'KNOWN' | 'PARTIAL' | 'UNKNOWN',
  previous: number | null,
  change: number | null,         // amount - previous, null when either is null
  changePercent: number | null,  // null also when previous is 0 or below, and when the change is more than ten times it
  missing: [{ code, count, fixPath }],
  notes: [{ code, amount?, date?, count? }],  // true, but nothing is Unknown because of it. VAT_IN_SALES: this much VAT is still inside, `atLeast: true` when some orders' VAT is not read yet
  category: 'OPERATIONS' | 'MARKETING' | 'OTHER' | null,  // expense lines only
  previousState: 'KNOWN' | 'PARTIAL' | 'UNKNOWN' | 'NONE',  // NONE: that month is before the store's first order
  hasDetail: boolean
}
```
A total is null when one of its parts is not fully known. Its `missing` is the list of all its parts, so net profit names everything that is missing. The two lines outside the profit never add to it. A screen shows a total that is null as Unknown and never shows its `knownAmount`: with a cost missing that would be too much profit. An amount below zero stays as it is: a loss is `-1200`.

## The answer
```
{
  month, currency, timezone,
  firstMonth, currentMonth,                    // the months a screen can go to, YYYY-MM
  range: { from, to }, complete: boolean,     // false: the current month, up to today
  previousRange: { from, to },
  revenue: { basis: 'ORDER_PLACED' | 'DELIVERED', assumed: boolean, note, pending: { orders, netRevenue, unknownOrders } | null },
  orders: { counted, cancelled, otherCurrency },
  versions: { contract, orderDiscountNet, salesWithoutTax, adSpendFreshness, expenses, courierProfit },
  lines: [...],
  dataQuality: [...]              // as in Money
}
```

## Months and comparison
- A month is the calendar month in the store's time zone. The current one runs from day 1 up to today.
- A complete month is compared with the whole month before, also when that one is shorter. The current month is compared with the same days of the month before: 1 to 15 March with 1 to 15 February. On 30 March that is all of February, and `previousRange` says so.
- In the current month a cost that repeats counts by day, as in Money: on 10 March, 10 of the 31 days of rent. A screen can say "rent so far this month". A cost paid once counts whole on its day.
- Today is not over, so the current month's last day is a part of a day. The answer says `complete: false`; no number is stretched to a full day.
- A refund lowers the month the order was placed in, as in Money. So a month that is over can still change. A month the merchant closed keeps its figures: docs/MONTH_CLOSING.md.
- **Different rules.** Both months are always worked out now, with the rules in force now, so they can be compared. A stored figure from before a switch is another matter: a saved report keeps its `versions`, and when they differ from now, no change is worked out against it (`change: null`, code `RULES_CHANGED`).

## What can be missing
| Code | When | `fixPath` |
| --- | --- | --- |
| `PRODUCT_COST` | sold units without a cost | `/app/finance?tab=costs` |
| `PAYMENT_FEE` | orders without a payment fee | `/app/finance?tab=costs` |
| `SHIPPING_COST` | orders without a shipping cost | `/app/settings?tab=shipping` |
| `RETURN_NOT_CHECKED` | returned orders nobody said anything about, see below | `/app/finance?tab=returns&month=YYYY-MM` |
| `REFUND_WITHOUT_PRODUCT` | money given back that belongs to no line, and nobody read how much of it was shipping | `/app/orders` |
| `LINE_NOT_READABLE`, `TAX_NOT_READ` | `docs/ORDER_DISCOUNTS.md`, `docs/SALES_WITHOUT_TAX.md` | `/app/integrations#shopify-integration` |
| `SHIPPING_CHARGE` | Shopify gave no shipping amount for an order | `/app/integrations#shopify-integration` |
| `OTHER_COST` | an extra order cost that cannot be worked out | `/app/finance?tab=costs` |
| `EXCHANGE_RATE` | an expense that cannot be converted | `/app/finance?tab=entries&month=YYYY-MM` |
| `ADS_STOPPED`, `ADS_BEFORE_FIRST_READ`, `ADS_OTHER_CURRENCY` | a channel not read for too long; days before its first import; an ad account in another currency | `/app/integrations#meta-integration`, `#tiktok-integration` or `#google-ads-integration` |
| `ADS_NOT_AVAILABLE` | the plan needs a channel chosen first | `/app/settings?tab=billing` |
| `TOO_MANY_ORDERS` | more orders than one read allows; every line from orders is Unknown, not a part | null |

A code a screen does not know gets a general sentence.

`count` is how many things are missing, or null when that is not known. 

With a courier, sales count when it delivers them, and `revenue.pending` lists what is on its way (docs/COURIER_PROFIT.md). Without a courier, sales are **Assumed** at order creation: `revenue.assumed` is true and the note says it. Shopify's fulfilment is never called delivery.

### Notes: true, and nothing is Unknown because of them
| Code | On | Says |
| --- | --- | --- |
| `RETURNS_NOT_CONFIRMED`, with `amount` | `returnLosses`, `netProfit` | return costs that are recorded and not confirmed. Not counted, as in Money |
| `ADS_KNOWN_UP_TO`, with `date` | its ad line, `profitAfterAds`, `netProfit` | the last days of ad spend are not read yet, at most 3 |
| `ADS_DISCONNECTED`, with `date` | its ad line | spend after that day is not counted |
| `RETURNS_BY_SETTING`, with `count` | `returnLosses` | returned orders that count as back in stock by the store's setting, not because anyone checked (`docs/RETURN_DEFAULT.md`) |

### Returned orders
Money knows two cases, and this page follows both exactly.
- **A return cost that is recorded and not confirmed** is a note. Net profit stays known.
- **A returned order nobody said anything about** (units refunded, no inspection, no cost) makes `returnLosses` PARTIAL and net profit Unknown, with `RETURN_NOT_CHECKED` and the number of orders.

How a merchant solves the second case: on the page `/app/finance?tab=returns` (`docs/RETURNS_AND_NET_REVENUE.md`, `GET /costs/returns/open`), one order at a time. It uses these calls:
- `PUT /v1/stores/:storeId/costs/returns/orders/:orderId/inspection` with `{ condition: 'RECOVERABLE' | 'LOST', note? }`. That alone is enough: without a recorded cost the loss is then a known 0.
- `POST .../returns/orders/:orderId/costs` with `{ component, amount, reference, confirmed? }` for what the return cost.
- With a courier, the courier's return fee is recorded by itself and also solves it.

For a small form in the app, the detail of `returnLosses` lists the open ones: `open: [{ orderId, orderName, returnedUnits, date }]`, at most 100, the oldest first, with `openTotal`.

## Detail of one line
`{ key, month, currency, by, rows: [{ id, label, amount, state, knownAmount?, days? }], total }`, at most 100 rows, the largest first, with a last row "Other" for the rest, so the rows always add up to the line. A row of an expense that could only partly be converted is `PARTIAL` with `amount: null` and `knownAmount`.

| Line | `by` |
| --- | --- |
| Sales lines, shipping charged, ads | day |
| `productCosts` | cost price and extra costs |
| `shippingCost` | source: courier, Shopify shipping charge, your own rate (region rates included) |
| `paymentFees` | real and estimated |
| `returnLosses` | day it was confirmed |
| `otherOrderCosts` | category |
| `expense:<group>` | expense, with the days of the month it covers |
| Totals | no detail (`hasDetail: false`), 404 `PROFIT_AND_LOSS_NO_DETAIL` |

## Over time
`from` and `to` are months. Without `to`: the current month. Without `from`: six months in all. More than 12: 400 `PROFIT_AND_LOSS_TOO_MANY_MONTHS`. Months before the first order are left out, so `months[0]` can be later than `from`.
```
{
  currency, timezone, firstMonth, currentMonth,
  months: [{ month, range: { from, to }, complete, orders }],     // the oldest first
  revenue: { basis: 'ORDER_PLACED' | 'DELIVERED', assumed: boolean },  // each month has its own `pending`
  lines: [{
    key, label, section, kind, sign, id, category,                // as in the statement, in its order
    cells: [{ amount, knownAmount, state, shareOfNetSales, missing }],         // one per month, same order as `months`
    total: { amount, knownAmount, state, shareOfNetSales }
  }]
}
```
- Each month is the statement of that month, worked out now with the rules in force now.
- `total` is null when one month is not known. A screen shows Unknown, never the sum of the others.
- `knownAmount` is the part that is known when `amount` is null, so a graph can still draw the month and say what it lacks. Null when nothing is known. In `total` it adds up the known parts of the months.
- `shareOfNetSales` is percent of the net sales of the same month (or of all months, in `total`). Null when net sales are not known, 0 or below.
- A channel or group that a month did not have was 0 that month. The current month counts up to today (`complete: false`).

## The orders behind it
One row per order the month counts. Cancelled orders and orders in another currency are not in it, only in `counts`.

Query: `month`, `show` = `all` | `missing` | `loss` | `refunded`, `sort` = `date` | `netSales` | `profit`, `direction` = `desc` | `asc`, `page`, `limit` (50, at most 100). An order without the figure it is sorted by comes last both ways.
```
{
  month, currency, timezone, firstMonth, currentMonth, range, complete,
  truncated: boolean,                       // too many orders for one read: no orders and totals null
  counts: { total, counted, cancelled, otherCurrency, missing, loss, refunded },
  totals: { grossSales, discounts, refunds, taxInPrices?, netSales, productCosts, shippingCharged, shippingCost, paymentFees, otherOrderCosts, profit } | null,
  pagination: { page, limit, total, pages },
  orders: [{ orderId, name, date, amounts: { the same keys }, missing: [code], returnNotChecked }]
}
```
- `totals` are of the whole month, whatever is shown. Each one equals its line on the statement, and is null exactly when that line is.
- `profit` is the order's own profit: before return losses, ads and expenses, which do not belong to one order. So `totals.profit` less the statement's return losses is `profitBeforeAds`.
- `taxInPrices` is there only with the tax rule on.
- `missing` uses the codes of the statement. `returnNotChecked`: units came back and nobody answered. The order's profit is known; the month's return losses are not.
- No customer name, email, phone or address.

## Report, export, connected AI
- The report template `MONTHLY_PROFIT_AND_LOSS` uses this statement when the flag is on, and the money summary when it is off. Reports already saved or sent never change, and a schedule made before this keeps its own report type until the merchant edits it (`docs/REPORTS.md`).
- The CSV has the same lines in the same order: key, label, amount, state, previous, change. A null amount is an empty cell with its state beside it, never 0. Text cells are protected against formulas, as in every export. It needs the same role as the page and `exportData`. Exports are not in the audit log today, only changes are; this one is no exception until that is decided for all of them.
- MCP: `metrico_get_profit_and_loss`, offered only with the flag on. No single expense: a group's total only, because one expense can be one person's salary.

## Speed
Two reads of the Money statement, this month and the one before, at the same time. No read grows with the age of the store. Tested on 20,000 orders in a month with table statistics that are current, never made, and made when the table was empty. Above Money's order limit the answer is Unknown, not a part.

## Worked example, without a courier
| Line | March | |
| --- | ---: | --- |
| Gross sales | 100,000 | |
| Discounts | 8,000 | |
| Refunds | 6,000 | |
| **Net sales** | **86,000** | 100,000 - 8,000 - 6,000 |
| Product costs | 34,000 | |
| **Gross profit** | **52,000** | 86,000 - 34,000 |
| Shipping charged | 5,000 | |
| Shipping cost | 7,500 | |
| Payment fees | 1,200 | |
| Return losses | 800 | |
| Other order costs | 500 | |
| **Profit before ads** | **47,000** | 52,000 + 5,000 - 7,500 - 1,200 - 800 - 500 |
| Meta | 15,000 | |
| TikTok | 4,000 | |
| **Profit after ads** | **28,000** | 47,000 - 19,000 |
| Salaries | 10,000 | |
| Rent | 5,000 | |
| Software, 12,000 a year | 1,000 | |
| **Net profit** | **12,000** | 28,000 - 16,000 |

The same month with one product without a cost, 3 units sold, the rest of the costs 33,400: product costs are null with 33,400 known. Gross profit, profit before ads, profit after ads and net profit are null. Net profit's `missing` says `PRODUCT_COST`, 3. Net sales stay 86,000.

## Tests
The two examples; every shared line equal to Money for the same range, on random stores, with each flag on and off; a leap February, the 29th to 31st, daylight saving in Cairo; the current month; rows of every detail add up to its line; flag off; roles; another store's month; the CSV against the answer.

## Build order
1. The statement and its tests. 2. Detail, export, AI. 3. The report template. The demo store has the flag on. Paths for `fixPath` were checked by the frontend session.
