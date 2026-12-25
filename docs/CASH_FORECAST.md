# Cash forecast

**Hidden for now.** It stays hidden until it has a real forecasting model (AHM-327). The store flag `cash-forecast` is off by default. Off: `GET cash-forecast` answers 404 `CASH_FORECAST_NOT_ENABLED`, there is no `cash_runs_low` finding (the next daily run closes an open one), and the connected AI is not told about the tool. Settings and balances can still be read and saved, and nothing stored is removed.

Money in and out of the merchant's account per week, and the balance at the end of each week. The request and answer shapes, and every fixed meaning, are in section B of `docs/CASH_PLAN_CONTRACT.md`. This page says how the numbers are made.

| Call | Needs | What |
| --- | --- | --- |
| `GET /v1/stores/:storeId/business-performance/cash-forecast` | `viewMoney` | `weeks` 4 to 13, `includeSuggested`, `adSpendChangePercent` -100 to 200 |
| `GET` / `PUT .../cash-settings` | `viewMoney` / `editCosts` | Two payout delays (0 to 60 days) and the lowest balance the merchant accepts |
| `GET` / `POST .../cash-balances` | `viewMoney` / `editCosts` | The balances entered, newest first (the last 200). Never changed or removed: a correction is a new one |

MCP: `metrico_get_cash_forecast`. Finding: `cash_runs_low`. Nothing is written to a provider and no provider is called.

## Where the code is

| File (`src/modules/business-performance/`) | Does |
| --- | --- |
| `month-pace.ts` | `dailyPace`: the one projection, shared with the month pace |
| `cash-forecast.ts` | The week algorithm. Pure |
| `cash-orders.ts` | How an order was paid, what it brings in, what the courier says, the delivery rate. Pure |
| `cash-stock.ts` | Supplier payments, suggested orders, and the balance moved to today |
| `cash-forecast-texts.ts` | The warning, `assumptions` and `missing` |
| `cash-forecast.service.ts`, `cash-forecast.repository.ts` | One bounded read of the store's records |
| `cash-settings.*` | Settings and balances |

## How it is worked out

- **Weeks** run Sunday to Saturday. The first one starts today, so it can be a single day.
- **Two groups of orders.** Orders up to today are money already owed. Orders from tomorrow are the average of the last 28 full days, shaped by weekday, without growth. An order is in one group only.
- **How it was paid** comes from the order's gateways. Without one, a parcel with cash on delivery, or a matched gateway payment. Never from Shopify's payment status. Cash on delivery next to another gateway, or no evidence at all, is unknown, and then neither line can be shown.
- **Amount**: what the customer pays, refunds put back. For a cash on delivery parcel, what the courier collects when it says so in the store currency. A card order counts only when it was paid.
- **Payout day**: card is the order day plus the merchant's delay. Cash on delivery is the delivery day plus the delay, or the order day without a courier. No connected source gives real payout dates.
- **With a courier**, an order that is not delivered yet counts at the store's own rate: 1 less the share of cash on delivery orders that came back, over orders created 74 to 15 days ago, at least 30 finished. Under 30 the line is unknown, never 100%. A delivered order counts in full. A parcel that came back without being delivered brings 0 and still costs. One the customer sent back after delivery counts as collected on its delivery day: paying it back is a refund. An order from before the courier was connected is assumed delivered.
- **An order without a linked parcel** is expected on the usual days only. Once those have passed it is not expected again.
- **Shipping and fees** are shipping, return shipping, payment fees and other per-order costs, from the same resolvers as Money in & out. They leave once, on the order's payout day. Product cost and damage are not in them.
- **Refunds** are the refund payments that went through, at their daily pace. A refund already made on a card order that is not paid out yet lowers that payout.
- **Stock** is the unpaid payments of purchases that are not cancelled. A late one counts now. One without a date, one after the last week, and a purchase without known payments (`purchase_total`, also after it is received) are listed in `missing` and named in the warning. What the merchant left out of a purchase's total is not paid.
- **Suggested orders** are the buying plan's units on the order date the plan gives them, up to the last day of the forecast (the buying plan screen itself stops at its cover period): one order per supplier and order date, on that supplier's terms, arriving with its slowest product. An order without terms, or with a product of unknown cost, is left out and listed; the supplier's other orders stay. When the plan covers only the best-selling variants, the others are named and the state is not `OK`. The plan orders each product once, so a repeat order inside the 13 weeks is not included, and `assumptions` says so.
- **Fixed costs** are spread over the days of their month. **One-offs** count on their date.
- **Expenses** (store flag `expenses`, `docs/EXPENSES.md`) count whole on their payment day, never spread: repeating ones in `fixedCosts`, single ones in `oneOffs`, cash-only ones in `cashOnly`. Each week lists them in `expensePayments`. A late one counts now. One paid after the day of the balance lowers the opening balance; one paid on that day or before is in it already.
- **Ad spend** is the pace of the full days the ad accounts were read for. A day not read yet is left out, never 0. When the last one misses more than 3 full days, ad spend is unknown, also when no successful read is on record. It is the last successful read of the spend itself, per channel, the oldest one: reading only the campaign list does not count.
- **Balance**: moved to today only by supplier payments marked paid after its date. A payment on a purchase that was cancelled later counts too: the money left the bank. If the supplier gave it back, the merchant enters a new balance. A payment marked paid on the day of the balance is taken to be in it, and `assumptions` says so.
- **Warning**: judged over the weeks whose balance is known. A shortage in one of them is `BELOW_ZERO` or `BELOW_LEVEL` also when a later week is unknown; `lowest` and `shortBy` are then the lowest known week, and `message` says from which week on nothing is known. An unknown week makes every later balance unknown, so a shortage after it cannot be seen. `UNKNOWN` is for no balance, or no known short week and at least one unknown one; `lowest` is then null. It is also `UNKNOWN`, never `OK`, while something to pay inside the weeks may be missing: a purchase without known payments, a supplier payment without a date, or a suggested order without terms or a cost when those were asked for. The weeks and `lowest` keep their numbers then, and `message` says what they leave out. A payment due after the last week does not change the state.

## Unknown

A part that is not known makes its line null for that week, and with it the totals, the net and every later balance. `missing` says what to fill in. A courier fee is never guessed: `courier_shipping_fee` points to the merchant's own shipping cost in the cost settings, which must start before the orders it is for, `shipping_cost` and `shipping_and_fees` point to the shipping and the cost settings, and `courier_return_fee` says that only the courier can give that fee for now: the API takes a return shipping cost on an order, but no screen offers it yet. Amounts are rounded to cents only in the answer, so a total can differ from its shown parts by a cent.

## Limits

30,000 orders per read, and the 20,000 of Money in & out. A store beyond that sees its sales lines as unknown, never a part of them. With a courier 60 days of costs are read (more with a long delay), without one 28.

New sales, ad spend and refunds are counted from tomorrow, so what the rest of today brings is not in the first week. The return shipping of parcels still on the way is only in the pace of earlier orders.

## Rollout and recovery

Migration `20270102000000_cash_forecast` adds two tables (`CashSettings`, `CashBalance`) and changes nothing else, so the running code is not affected by it. Apply it before deploying the new code, which reads the tables on every forecast and in the daily findings run. It uses the trigger function of `20261231100000_audit_log`. To go back, deploy the earlier code; the tables can stay. Dropping them loses what merchants entered, so that is not part of a rollback. Both are deleted by `shop/redact`.
