# Contract v2.2: stock buying plan, cash forecast, price change results

Chosen by Ahmed on 2026-12-23. All paths are under `/v1/stores/:storeId`. Reads are deterministic and never call a provider. Metrico never changes Shopify, an ad account or a courier: purchases, balances and settings below are Metrico-owned records.

Shared rules
- A number that cannot be worked out is `null` with a reason. Never 0, never invented. A total with missing parts is `null` plus `knownAmount` and a count of what is missing.
- Amounts are plain numbers in the store currency (`currency` at the top of each answer). A record in another currency is converted with the existing FX module, or is unknown.
- Dates are store-local `YYYY-MM-DD`. Weeks are Sunday to Saturday.
- Everything here needs `viewMoney`. Viewers get nothing money-related. Writes need `editCosts`.
- Without a courier, revenue is Assumed: say so in `courier.note`. Shopify fulfilment is not delivery proof.

## A. Stock buying plan

`GET /inventory/buying-plan?coverDays=30` (coverDays 7..120: how long the new stock should last after it arrives)
```ts
{
  currency: string; today: string; coverDays: number;
  totals: { suggestedCost: number|null; knownCost: number; unitsWithoutCost: number; openPurchases: number; dueNext30Days: number|null; dueNext30DaysReason: string|null };
  suppliers: Array<{
    supplierName: string|null;            // null = no supplier set
    terms: SupplierTerms|null;
    orderBy: string|null;                 // earliest order date in the group
    suggestedCost: number|null; knownCost: number; unitsWithoutCost: number;
    items: Array<{
      variantId: string; productId: string; productTitle: string; variantTitle: string|null; sku: string|null;
      available: number|null; incoming: number|null; onOrder: number;   // onOrder: units on open purchases
      unitsPerDay: number|null; stockOutDate: string|null;
      status: 'REORDER_NOW'|'REORDER_SOON'|'OK';
      orderBy: string|null; arrivesBy: string|null;                      // orderBy + lead time
      suggestedUnits: number; unitCost: number|null; lineCost: number|null;
      reason: string;                                                    // one plain sentence
    }>
  }>;
  notPlanned: Array<{ variantId: string; productTitle: string; variantTitle: string|null; reason: string }>;  // no forecast, and why
  truncated: { shown: number; total: number } | null;                    // v1.6: a very large store plans only its best sellers
}
```
Suggested units = demand over (days until `orderBy` + lead time + safety buffer + coverDays) minus available stock minus stock already coming, never below 0. The units belong to the order date shown beside them: an order placed that day lasts the buffer and the cover days after it arrives (v1.8). An `OK` item is listed only when its order date falls within the cover days. Stock already coming = the larger of Shopify `incoming` and `onOrder`, so one delivery is not counted twice. The formula is one shared function, so the existing "Order at least N units" advice can move to it (see v1.7).

Supplier terms
`GET /inventory/suppliers`, `PUT /inventory/suppliers/terms`
```ts
type SupplierTerms = { supplierName: string; depositPercent: number; balanceDue: 'ON_ORDER'|'ON_ARRIVAL'|'DAYS_AFTER_ARRIVAL'; balanceDays: number|null; }
```
Purchases
`GET /inventory/purchases?status=&page=&limit=`, `GET /inventory/purchases/:id`, `POST /inventory/purchases`, `PUT /inventory/purchases/:id`, `POST /inventory/purchases/:id/status`, `POST /inventory/purchases/:id/payments/:paymentId/paid`
```ts
type Purchase = {
  id: string; supplierName: string|null; status: 'PLANNED'|'ORDERED'|'RECEIVED'|'CANCELLED';
  orderDate: string; expectedArrivalDate: string|null; receivedDate: string|null; notes: string|null; currency: string;
  lines: Array<{ variantId: string|null; title: string; units: number; unitCost: number|null; lineCost: number|null }>;
  total: number|null;
  payments: Array<{ id: string; label: 'DEPOSIT'|'BALANCE'|'OTHER'; dueDate: string|null; amount: number; paidDate: string|null; fromTerms: boolean }>;
  paymentsDifference: number|null;                                          // v1.9: total minus all payments, see below
  createdAt: string; updatedAt: string;
}
```
Payments default from the supplier terms and can be edited. Nothing is deleted: a purchase is cancelled. Marking RECEIVED does not change Shopify stock; the screen says so.

Requests and lists (v1.1)
| Call | Body | Answer |
| --- | --- | --- |
| `GET /inventory/suppliers` | | `{ suppliers: Array<{ supplierName: string; terms: SupplierTerms\|null; variants: number }> }` |
| `PUT /inventory/suppliers/terms` | `SupplierTerms` | `SupplierTerms` |
| `GET /inventory/purchases` | | `{ currency, items: Purchase[], pagination: { page, limit, total } }` |
| `POST /inventory/purchases` | `{ supplierName: string\|null, status: 'PLANNED'\|'ORDERED', orderDate, expectedArrivalDate: string\|null, notes: string\|null, lines: [{ variantId: string\|null, title, units, unitCost: number\|null }], payments?: [{ label, dueDate, amount }] }` | `Purchase` |
| `PUT /inventory/purchases/:id/notes` | `{ notes: string\|null }`, also of a received or cancelled purchase | `Purchase` |
| `PUT /inventory/purchases/:id` | the same without `status`; a payment sent with its `id` keeps its `paidDate` | `Purchase` |
| `PUT /inventory/purchases/:id/costs` | `{ freightAmount?: number\|null, customsAmount?: number\|null, prices?: [{ line, unitCost: number\|null }] }`, `line` from 0; what is left out stays. Also of a received purchase, not of a cancelled one (`PURCHASE_CLOSED`) | `Purchase` |
| `POST /inventory/purchases/:id/status` | `{ status, date?: 'YYYY-MM-DD' }` (ordered or received date) | `Purchase` |
| `POST /inventory/purchases/:id/payments/:paymentId/paid` | `{ paidDate: 'YYYY-MM-DD'\|null }` (null undoes it) | `Purchase` |

- `payments` left out on create: the server builds them from the supplier terms. The frontend never works them out. Without terms or a known total, no payment is made up: the list is empty and the forecast says so in `missing`.
- `payments` left out on an edit leaves them as they are. An edit that would drop or change a **paid** payment is refused (409) until it is marked unpaid.
- A `dueDate` that depends on an arrival date nobody has entered is null. The forecast lists that payment in `missing` instead of guessing a week.
- Received and cancelled purchases are closed for edits. The payments of a received one can still change (v1.8); those of a cancelled one can only be marked paid or unpaid. Unpaid payments of a cancelled purchase are not in the forecast.
- Every variantId must belong to the store.

Fixed meanings (v1.4)
- The deposit is due on `orderDate`. The balance follows `balanceDue`: the order date, the arrival date, or `balanceDays` after arrival (the received date once received, else the expected one).
- `fromTerms` is true for a payment the server built from the supplier terms. While unpaid it follows the purchase: a changed order, arrival or received date moves its due date, and a changed total changes its amount (the balance is the total minus what is paid or already fixed by hand). A payment the merchant typed or edited has `fromTerms: false` and never moves. A paid payment never moves.
- `POST /inventory/purchases` also takes `status: 'RECEIVED'` with an optional `receivedDate` (the order date when left out), and a `paidDate` on a payment: bought, here and paid in one step. No date can be after today.
- `freightAmount` and `customsAmount` are optional on create and edit (left out of an edit: unchanged; null: not said). `total` has them, `goodsTotal` does not. A deposit from the supplier terms is a share of the goods; the rest is in the balance. `lines[].landedUnitCost` is one unit with its share of them. `setsProductCost`: it arrived and its prices are the product cost since then (docs/COST_MODEL.md). `canSetProductCost` false: no price can make it do that, because it was cancelled, arrived before stock orders set costs, or has no product of the shop.
- Later changes to a supplier's terms do not touch existing purchases.
- `dueNext30Days` adds unpaid payments due up to 30 days from today, overdue ones included. If one has no date or cannot be converted it is null, and `dueNext30DaysReason` says why.
- The dates for ordered, received and paid are today or earlier; a later one is refused.
- The supplier comes from the existing planning rule (variant, then product, then store default). The screen sets it with the existing `PUT /inventory/planning/overrides`, which needs `editSettings`.

Safe writes (v1.5)
- `POST /inventory/purchases` accepts an optional `clientRequestId` (UUID), unique per store and enforced by the database. A repeat with the same id answers 200 with the purchase that already exists, also when two requests arrive together. The id of another store is never matched.
- `payments: []` on create or edit means "no payments" and is accepted when no payment is paid. The server does not build them again until the merchant asks by leaving `payments` out on a new purchase.

Fixed meanings (v1.6)
- `onOrder` counts units on PLANNED and ORDERED purchases, so a planned purchase is not suggested (or paid for in the forecast) a second time. Only ORDERED units can take a variant out of `REORDER_NOW`: a plan is not an order. A variant whose units are only planned stays `REORDER_NOW` with `suggestedUnits` 0, and `reason` says to place the order.
- Status changes allowed: PLANNED to ORDERED, RECEIVED or CANCELLED; ORDERED to RECEIVED or CANCELLED. Anything else is refused (409).
- A purchase is in the store currency at the time it was created. A Shopify unit cost in another currency is unknown (`unitCost: null`), as everywhere else in Metrico.
- (v1.7) The existing findings keep their "Order at least N units" numbers for now: they cover only the lead time and the buffer, so they are lower than this list. Moving them to this formula is a separate change that waits for Ahmed.

Payments and the total (v1.8)
- `PUT /inventory/purchases/:id/payments`, body `{ payments: [{ id?, label, dueDate, amount }] }` and nothing else, answer: the `Purchase`. It is the full list, as in the PUT of the purchase. Allowed on PLANNED, ORDERED and RECEIVED; CANCELLED is 409 `PURCHASE_CLOSED`. Changing or dropping a paid payment is 409 `PURCHASE_PAYMENT_PAID`; an unknown or repeated id is 400 `PURCHASE_PAYMENT_UNKNOWN`. An empty list means there is nothing to pay.
- While a balance from the terms is unpaid and untouched, it takes up any other change (deposit lowered from 300 to 100: balance 900). Only lowering or removing that balance itself, or a payment when no such balance is left, leaves money out of the plan (v1.9).
- What is left out never comes back by itself. When the total rises later, only the rise is added, from the supplier terms, also when every payment was edited or replaced by hand. The same total always gives the same payments, whatever it was in between.
- A new date or label never changes what is left out (v1.9).
- A total and payments in one save (v1.9): with a higher total, the payment edit counts first and the rise second (balance removed, 1,000 to 1,500: 450 and 350). With a lower total, payments that add up to the new total leave nothing out.
- Removing a payment that was typed for a left-out part gives its amount to the balance that is still open.
- `paymentsDifference` (v1.9) is the total minus every payment, paid ones included. Above 0: that much has no payment. Below 0: the payments are more than the total. 0: they add up. Null when the total is unknown, or when there are no payments and the merchant has not said there is nothing to pay. With "nothing to pay" on a known total it is the whole total.
- A purchase whose payments are not known makes `dueNext30Days` null, also after it is received, until payments are entered or an empty list is sent.
- Half a cent is rounded up.

## B. Cash forecast

`GET /business-performance/cash-forecast?weeks=13&includeSuggested=false&adSpendChangePercent=0` (weeks 4..13, change -100..200)
```ts
{
  currency: string; today: string;
  balance: { amount: number; asOfDate: string; ageDays: number } | null;    // null: the merchant has not entered it
  settings: { codPayoutDelayDays: number|null; cardPayoutDelayDays: number|null; lowCashLevel: number|null };
  courier: { connected: boolean; note?: string };
  weeks: Array<{
    from: string; to: string;
    opening: number|null; closing: number|null;                               // null without a balance
    in:  { cod: number|null; card: number|null; total: number|null };
    out: { adSpend: number|null; stock: number|null; shippingAndFees: number|null; refunds: number|null; fixedCosts: number|null; oneOffs: number|null; total: number|null };
    net: number|null;
    stockPayments: Array<{ purchaseId: string|null; supplierName: string|null; label: string; dueDate: string; amount: number; suggested: boolean }>;
  }>;
  lowest: { week: string; closing: number } | null;
  warning: { state: 'OK'|'BELOW_LEVEL'|'BELOW_ZERO'|'UNKNOWN'; week: string|null; shortBy: number|null; message: string };
  assumptions: Array<{ key: string; text: string }>;                          // plain sentences: what it is built from
  missing: Array<{ key: string; text: string; fixPath: string|null }>;        // what the merchant can fill in
}
```
`GET/PUT /business-performance/cash-settings` (the three settings), `GET/POST /business-performance/cash-balances` (append-only history: amount, asOfDate, note).

Rules
- This is cash, not profit. Product cost is **not** a weekly cost line; buying stock is the cash event, taken from purchase payments. If there are no purchases, say so in `missing`.
- `includeSuggested=true` adds the buying plan's suggested orders, on the supplier's terms, marked `suggested: true`. This answers "can I afford to restock and still run my ads?". There is one order per supplier and order date, with the units for that date. Each product is ordered once: a repeat order is not included, and `assumptions` says so (v1.9). It covers every order due up to the last day of the forecast, also after the 30 cover days of the buying plan screen, with the same formula for the units (v2.1).
- Future sales, ad spend, shipping and refunds use the recent daily pace, by the same method as `month-pace.ts` (extend it, no second projection engine). No growth is invented.
- Cash already owed (delivered COD not paid out, card payments not paid out) comes in on its real date where a source gives one, else after the payout delay.
- A payout delay the merchant has not set is not guessed: `cod`/`card` is null and `missing` asks for it.
- If a courier is connected, expected COD uses the store's real delivery rate. If not, sales are assumed delivered, and `courier.note` says so.
- `lowCashLevel` is its own setting. Do **not** reuse the Brain's `minCashPosition`: that one measures 30 days of money in minus fixed costs, not a balance.
- An unpaid payment whose due date has passed counts in the current week.
- `adSpendChangePercent` changes ad spend only; `assumptions` says that sales are kept as they are.
- Cash on delivery of an order the customer sent back after delivery was collected: it comes in after the payout delay, and paying it back is a refund. A parcel that came back undelivered brings nothing (v2.1).
- A day the ad accounts were not read for yet is left out of the ad pace, never 0. When the last sync misses more than 3 full days, `adSpend` is null and `missing` has `ad_spend` (v2.1).

Requests (v1.1)
- `PUT /business-performance/cash-settings`: any subset of the three settings; null clears one. Answer: the settings.
- `POST /business-performance/cash-balances`: `{ amount, asOfDate, note: string|null }`, answer: the saved balance. A negative amount is allowed (overdraft); a future `asOfDate` is refused. `GET`: `{ currency, items: [{ id, amount, asOfDate, note, createdAt }] }`, newest first. The balance used is the latest `asOfDate`, then the latest saved. Balances and `lowCashLevel` are answered in cents; what was entered is kept to six decimals (v2.1). A supplier payment marked paid on the day of the balance is taken to be in it, and `assumptions` has `paid_on_balance_day` (v2.1).
- The forecast starts from that balance and moves it to today only with cash movements that are really known since `asOfDate`. A supplier payment counts as paid also when its purchase was cancelled later (v1.9). Payments of expenses move it too, with the store flag `expenses`: marked paid, or taken as paid on their day when the merchant does not mark them, which `assumptions` says (`expenses_taken_as_paid`, `docs/EXPENSES.md`). If the movements are not known, it starts from the balance as entered, and `assumptions` says so with the date.

Fixed values (v1.2)
- `lowest.week` and `warning.week` are the week's `from` date. When a later week is unknown, `lowest` and `shortBy` are over the known weeks and `message` says so. `lowest` is null without a balance, or when a week is unknown and no known week is short (v2.0).
- `warning.state` is `BELOW_ZERO` if any week closes below zero, else `BELOW_LEVEL` if any week closes below `lowCashLevel`. `warning.week` is the first week that does. `UNKNOWN` without a balance, or when no known week is short and some week cannot be worked out: a shortage in a known week is a fact, also when a later week is unknown (v1.8).
- Never `OK` while something to pay inside the weeks may be missing (v2.0): "cash stays above zero" would then be more than Metrico knows. The state is `UNKNOWN` when there is a purchase without known payments, a supplier payment without a date, or, with `includeSuggested`, a suggested order without terms or a cost, or a plan cut short to the best-selling variants (v2.1). `week` and `shortBy` are null, the weeks and `lowest` keep their numbers, and `message` says what is known and what is left out. A known shortage is still `BELOW_ZERO` or `BELOW_LEVEL`. A payment due after the last week does not change the state.
- `warning.shortBy` is how much is missing at the lowest week: measured to 0 for `BELOW_ZERO`, to `lowCashLevel` for `BELOW_LEVEL`. Null otherwise.
- `missing[].key`: `balance`, `cod_payout_delay`, `card_payout_delay`, `low_cash_level`, `purchases`, `payment_date`, `purchase_total` (a purchase whose payments are not known), `courier_shipping_fee`, `courier_return_fee` (v1.9), `shipping_cost` (v2.2: the merchant's own shipping cost; `shipping_and_fees` is then the payment fee and other costs); others may be added, so show the text of an unknown key. `payment_method` (orders saved before Metrico read how they were paid) has `/app/integrations#shopify-integration` as `fixPath`: "Sync all Shopify data" there re-imports the full order history (v2.2).
- `assumptions[].key` includes `ad_spend_change` when `adSpendChangePercent` is not 0.
- `stockPayments[].label`: `DEPOSIT`, `BALANCE` or `OTHER`, as on purchases.

## C. Price change results

`GET /business-performance/price-changes?days=90&productId=&page=1&limit=20`
```ts
{
  currency: string; recordingSince: string|null;
  courier: { connected: boolean; note?: string };              // v1.6: the same shape as the cash forecast
  items: Array<{
    id: string; variantId: string; productId: string; productTitle: string; variantTitle: string|null;
    changedOn: string; oldPrice: number; newPrice: number; changePercent: number;
    source: 'SHOPIFY'|'ORDERS';                                // ORDERS: read from what past orders were charged
    windowDays: number;                                        // same length before and after; see Fixed meanings
    before: Side; after: Side;
    change: { unitsPerDayPercent: number|null; profitPerDay: number|null; profitTotal: number|null };
    verdict: 'BETTER'|'WORSE'|'NO_CLEAR_CHANGE'|'TOO_EARLY'|'NOT_ENOUGH_SALES'|'COST_UNKNOWN';
    alsoChanged: Array<{ key: 'AD_SPEND'|'OUT_OF_STOCK'|'DISCOUNTS'|'ANOTHER_PRICE_CHANGE'|'STORE_DEMAND'; text: string }>;
    message: string;                                           // one plain sentence
  }>;
  pagination: { page: number; limit: number; total: number };
}
type Side = { from: string; to: string; units: number; inStockDays: number; unitsPerDay: number|null; netRevenue: number|null; profitPerUnit: number|null; profitPerDay: number|null };
```
Rules
- Record a price change wherever Shopify variants are written (bulk sync, single sync, webhook). First sight of a variant is not a change. Same price is not a change. A late, older webhook must not record a false change.
- Older changes are read from order lines' original unit price, only when the new price holds for several orders over more than one day. A single odd order, a draft order price or another currency is not a change.
- Unit rate counts days the variant could be bought. Profit comes from the existing line economics after product cost, discounts and refunds; unknown cost gives COST_UNKNOWN, not a guess.
- It shows what happened after the change, never "because of" it. `alsoChanged` lists other things that moved.

Fixed meanings (v1.3)
- `days` is any whole number from 7 to 365. The screen offers 30, 90 and 180.
- Both sides always cover `windowDays` complete store days. It is the number of complete days since the change, up to 28, and shorter if another price change cuts either side. From 7 days on it is cut to whole weeks (7, 14, 21 or 28), so both sides have the same weekdays; the days come off the ends far from the change (v1.8).
- Under 7 complete days the verdict is `TOO_EARLY`: both sides still have the same length, and every value in `change` is null. With no complete day yet, `windowDays` is 0 and the side values are null.
- `unitsPerDay` and `profitPerDay` are per day the variant could be bought (`inStockDays`), so a stock-out does not look like lost demand.
- `change.profitPerDay` = after minus before. `change.profitTotal` = that difference times `after.inStockDays`: the extra or lost profit over the days it was on sale since the change, inside the window. Null when either side's profit is unknown.

Fixed meanings (v1.6)
- The day of the change is on neither side: `before` ends the day before it, `after` starts the day after it.
- With `windowDays` 0, each side has `from` and `to` equal to `changedOn`, `units` and `inStockDays` 0, and every other value null.
- `source: 'ORDERS'` items come from online store orders only (no draft, POS, test, cancelled or B2B order) and only from on or before `recordingSince`.
- Profit means sales after discounts and refunds minus product cost, before ads, shipping and fees. `profitPerUnit` is per unit kept (sold minus refunded); `units` and `unitsPerDay` count units sold.
- `BETTER` and `WORSE` need a move of at least 10% and of two standard errors. Otherwise `NO_CLEAR_CHANGE`; `message` says whether it is about the same, too small to be sure, or not settled yet (v1.8).
- While the last after day is less than 21 days old, `BETTER` must also hold after the after side loses the share of ordered units that was cancelled or refunded before. The figures shown stay the real ones (v1.8).
- A new price that settles within 7 days after an order at the old price is not reported.
- `COST_UNKNOWN` also covers a refund without a value and costs still being prepared; `message` gives the real reason.

## Advisor and MCP
- Findings: `cash_runs_low` (money), `purchase_payment_due` (money), `price_change_worse` (money). Registered in `src/finding-sources.ts`, with money at stake and a named, numeric suggestion.
- Read-only MCP tools: `metrico_get_cash_forecast`, `metrico_get_buying_plan`, `metrico_get_price_changes`, in the same style as the others, in `docs/MCP_CATALOGUE.md` and in `metrico_start_here`.
- Demo dataset: a supplier with terms, one planned and one ordered purchase, a balance, settings and two price changes, so every screen has content in demo mode.
- Every GET above answers in demo mode with the usual `dataMode` envelope and demo scenarios. Writes stay blocked in demo.
