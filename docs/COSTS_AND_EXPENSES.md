# Costs and expenses

Everything a store pays for in one month, in one list: stock, salaries, rent, apps, ads, shipping, fees, once or repeating. The page of Ahmed's choice of 2026-12-28 that replaces the separate pages for expenses, costs, VAT and the buying plan.

`GET /v1/stores/:storeId/business-performance/costs-and-expenses?month=2026-12&kind=STOCK,SALARY&repeats=repeating|once&page=1&limit=50`

Needs `viewMoney`. No month: the current one. A month ahead, up to a year, has the payments that are coming. Code: `src/modules/business-performance/costs-and-expenses.ts` (pure) and `.service.ts`. It adds up what other services work out and has no money rule of its own.

## Two figures that differ on purpose

| | What it is | Example: 60 jeans bought for 6,000 | Example: 1,200 a year for software, paid in January |
| --- | --- | --- | --- |
| `month` | The money of its payments in the month | 6,000 | 1,200 in January, none in February |
| `inProfit` | What it puts into the profit of the month | 0. The jeans are a cost when they sell, in "Cost of the products sold" | 100 in every month |

- `totals.inProfit` is the costs of the profit and loss of the month, to the cent. A test holds them together.
- `totals.bills` is `{ total, paid, stillToPay, late, notConverted }` of what the merchant enters: stock, salaries, expenses. Ads, courier fees and payment fees are taken by the companies themselves; Metrico knows the cost, not the payment, so `month` is null there.
- `totals.planned` is planned stock orders. It is in no other total.
- The current month also has older payments that are still late. `totals` are of the whole month, whatever is filtered.

## A row

| Field | Meaning |
| --- | --- |
| `kind` | `STOCK`, `SALARY`, `RENT`, `UTILITIES`, `SOFTWARE`, `MARKETING`, `OTHER`, `NOT_A_COST` (a loan, money the owner takes), and worked out by Metrico: `PRODUCT_COST`, `ADS`, `SHIPPING`, `PAYMENT_FEES`, `RETURNS`, `ORDER_COSTS`, `STOCK_LOSS`. A group of the merchant's own is `OTHER`, or `MARKETING` by its category; `group` has its name |
| `source`, `id` | What to open and change: `EXPENSE` (`/costs/expenses/:id`), `SALARY` (`/costs/salaries/:id`), `STOCK_ORDER` (`/inventory/purchases/:id`), `OLD_COST` (`/costs/fixed`, `/costs/one-offs`), `STOCK_LOSS` (`/costs/stock-losses/:id`, docs/STOCK_LOSSES.md), `AUTOMATIC` (nothing: `id` is null) |
| `name`, `details`, `paidTo`, `group` | "60 × Striped jeans", the merchant's own words, who gets the money |
| `date`, `repeat` | The last payment in the month, or the order date. `repeat` is null for `AUTOMATIC` |
| `amount`, `knownAmount`, `state` | The whole thing: a stock order in full, an expense for its payments in the month, an automatic one for the month so far. With VAT that comes on top. `amount` null: not (fully) known, never 0 |
| `payments[]` | `{ expenseId, periodStart, paymentId, part, date, amount, status, paidAssumed, paidDate }`. `status`: `PAID`, `LATE`, `DUE_SOON` (within 7 days), `UPCOMING`, `SKIPPED`, `PLANNED`. The ids are what the calls that mark it paid need |
| `vat` | `{ amount, percent, onTop }`, already inside `amount`. Null: none, or not said (`vatSaid` false). On `SHIPPING` it is the VAT on all fees of the courier, cash collection included |
| `stock` | `{ status, setsProductCost, canSetProductCost, units, lines[], freightAmount, customsAmount, expectedArrivalDate, receivedDate, currency }` on stock orders, in the currency of the order. `lines[].landedUnitCost` is one unit with its share of the freight and customs, null while it is not known. `setsProductCost`: it arrived and the profit uses its prices (docs/COST_MODEL.md). `canSetProductCost` false: no price can make it do that, because it was cancelled, arrived before stock orders set costs, or has no product of the shop. |

Order: late, due soon, then the newest, then what Metrico works out itself.

## Adding and changing

There is no new way to write: an expense, a salary and a stock order are saved by their own calls (docs/EXPENSES.md, docs/CASH_PLAN_CONTRACT.md). `notes` is the details field of an expense and a stock order. A salary has none.

`warnings[]` says when packaging looks entered in the wrong place, for the whole month and whatever is filtered: `{ key, items[], rows[{ key, name }] }`. The keys are in docs/STOCK_LOSSES.md.
