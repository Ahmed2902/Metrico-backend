# Monthly profit and loss

Contract v0.1 for AHM-325, a proposal. Nothing here is built.

One month on one page, from gross sales down to net profit, the way an accountant reads it. It is another view of the Money statement (`docs/MONEY_IN_OUT.md`). There is no second calculation: the lines come from the same statement builder and the same expense reads, and a test proves that every line Money also shows is equal to Money for the same days.

Store flag `profit-and-loss`, off by default. Off: 404 `PROFIT_AND_LOSS_NOT_ENABLED`.

## Calls
All need `viewMoney` and an active plan. Nothing is written.

| Call | What |
| --- | --- |
| `GET /v1/stores/:storeId/business-performance/profit-and-loss?month=2026-03` | The statement. Without `month`: the current month of the store |
| `GET .../profit-and-loss/lines/:key?month=2026-03` | What one line is made of |
| `GET /v1/stores/:storeId/exports/profit-and-loss?month=2026-03&format=csv` | The same lines as a file. Needs `exportData` too |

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
| Orders | `shippingCharged`, what customers paid | + |
| | `shippingCost` | - |
| | `paymentFees` | - |
| | `returnLosses` | - |
| | `otherOrderCosts` | - |
| | **`profitBeforeAds`** | total |
| Ads | `ads:META`, `ads:TIKTOK`, `ads:GOOGLE_ADS`: a channel that is connected or had spend | - |
| | **`profitAfterAds`** | total |
| Expenses | `expense:<group>`, one line for each group with a cost in the month, the largest first | - |
| | **`netProfit`** | total |
| Outside the profit | `taxCollected`: "VAT collected from customers" | not counted |
| | `cashOnly`: loan repayments, money the owner took out | not counted |

`profitBeforeAds`, `profitAfterAds` and `netProfit` are Money's `contributionBeforeAds`, `contributionAfterAds` and `netProfit`. `grossProfit` is new: `netSales - productCosts`, from those two lines.

**VAT is in one place only.** With the tax rule on, `taxInPrices` is the VAT that was inside prices and is taken out of sales. `taxCollected` is all VAT customers paid, also when it was added on top of the price or belongs to shipping. It is shown for information and never subtracted again. Until the tax rule is on, `taxCollected` is Unknown with `TAX_NOT_READ`, never 0.

**Expense lines.** With the `expenses` flag on: the merchant's groups, and older fixed and one-off costs under their category. Off: the categories. Together they equal Money's `fixedCosts + oneOffExpenses` to the cent. A quarterly or yearly cost counts equal per month, a payment over the days it covers (`docs/EXPENSES.md`).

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
  changePercent: number | null,  // null also when previous is 0 or below
  missing: [{ code, count, fixPath }],
  hasDetail: boolean
}
```
A total is null when one of its parts is not fully known. Its `missing` is the list of all its parts, so net profit names everything that is missing. An amount below zero stays as it is: a loss is `-1200`.

## The answer
```
{
  month, currency, timezone,
  range: { from, to }, complete: boolean,     // false: the current month, up to today
  previousRange: { from, to },
  revenue: { basis: 'ORDER_PLACED', assumed: boolean, note },
  orders: { counted, cancelled, otherCurrency },
  versions: { contract, orderDiscountNet, salesWithoutTax, adSpendFreshness, expenses },
  lines: [...],
  dataQuality: [...]              // as in Money
}
```

## Months and comparison
- A month is the calendar month in the store's time zone. The current one runs from day 1 up to today.
- A complete month is compared with the whole month before, also when that one is shorter. The current month is compared with the same days of the month before: 1 to 15 March with 1 to 15 February. On 30 March that is all of February, and `previousRange` says so.
- Today is not over, so the current month's last day is a part of a day. The answer says `complete: false`; no number is stretched to a full day.
- A refund lowers the month the order was placed in, as in Money. So a closed month can still change. The page says it.
- **Different rules.** Both months are always worked out now, with the rules in force now, so they can be compared. A stored figure from before a switch is another matter: a saved report keeps its `versions`, and when they differ from now, no change is worked out against it (`change: null`, code `RULES_CHANGED`).

## What can be missing
| Code | When | Where to fix it |
| --- | --- | --- |
| `PRODUCT_COST` | sold units without a cost | product costs |
| `SHIPPING_COST`, `PAYMENT_FEE` | orders without one | shipping and fee settings |
| `RETURN_NOT_CHECKED` | returned parcels without a result | returns |
| `REFUND_WITHOUT_PRODUCT` | money given back that belongs to no line | the orders |
| `LINE_NOT_READABLE`, `TAX_NOT_READ` | `docs/ORDER_DISCOUNTS.md`, `docs/SALES_WITHOUT_TAX.md` | order sync |
| `EXCHANGE_RATE` | an expense that cannot be converted | expenses |
| `ADS_STOPPED`, `ADS_NOT_AVAILABLE` | a channel not read for too long, or not chosen in the plan | connections, plan |
| `ADS_OTHER_CURRENCY` | an ad account in another currency | connections |
| `TOO_MANY_ORDERS` | more orders than one read allows | none: every line from orders is Unknown, not a part |

`count` is how many things are missing, or null when that is not known. `fixPath` is a path in the app, or null. The frontend session confirms the paths.

Without a courier, sales are **Assumed** at order creation: `revenue.assumed` is true and the note says it. Shopify's fulfilment is never called delivery.

## Detail of one line
`{ key, month, currency, by, rows: [{ id, label, amount, state, days? }], total }`, at most 100 rows, the largest first, with a last row "Other" for the rest, so the rows always add up to the line.

| Line | `by` |
| --- | --- |
| Sales lines, shipping charged, ads | day |
| `productCosts` | cost price and extra costs |
| `shippingCost` | source: courier, regional rate, merchant's own |
| `paymentFees` | real and estimated |
| `returnLosses` | day it was confirmed |
| `otherOrderCosts` | category |
| `expense:<group>` | expense, with the days of the month it covers |
| Totals | no detail (`hasDetail: false`), 404 `PROFIT_AND_LOSS_NO_DETAIL` |

## Report, export, connected AI
- The report template `MONTHLY_PROFIT_AND_LOSS` uses this statement when the flag is on. Reports already saved or sent never change.
- The CSV has the same lines in the same order: key, label, amount, state, previous, change. A null amount is an empty cell with its state beside it, never 0. Text cells are protected against formulas, as in every export.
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
1. The statement and its tests. 2. Detail, export, AI. 3. The report template. Tax lines come with the tax work and are left out until then.
