# Sales and profit without tax

Contract v1.0, accepted by the orchestrator on 25 December 2026. Built: reading and storing the tax ("Data"), the rule, the switch and the readers. Metrico switches it on by itself, store by store ("The switch"). Decision by Ahmed: leave VAT out of sales and profit, always where an order has it, and work out an order without VAT as it is.

## Why
Many shops in Egypt show prices with VAT in them. Shopify then sends line prices, refunds and shipping with the tax inside (`Order.taxesIncluded` = true). Metrico does not read that field, takes the whole price as sales and calls it "ex-tax". Sales, profit, margin and break-even are too high by the VAT: 14 of every 114. When a shop adds tax on top, or charges none, today's numbers are right.

## The rule
It builds on the line value after all discounts (docs/ORDER_DISCOUNTS.md) and lives in the same two places, one TypeScript function (`lineWorth`) and one SQL fragment (`lineNetWithoutTaxSql`, `lineRefundSql`).

- **Tax on top** (`taxesIncluded` false): nothing comes off.
- **Tax in the price** (`taxesIncluded` true): line value after all discounts, minus the sum of that line's own `taxLines`. Shopify describes a tax line's amount as "after discounts and before returns", so both cover the same units.
- **Shipping paid by the customer**: the same with the shipping line's own `taxLines`, less the tax of refunded shipping.
- **Refunds**: the refund line's `subtotal` minus its `tax`. A fully refunded line is exactly 0. Units removed without a refund take their share of the value without tax, as today.
- Never a rate, and never the order's tax spread over its lines.

- **Money given back that belongs to no line** (an order adjustment) stays Unknown in the sales of a product, because it cannot be placed on one. It lowers the store's net sales by its whole amount, as in Shopify, whether prices include tax or not (docs/CALCULATION_RULES.md). A refund of shipping lowers the shipping charged, not the sales.
- **An exchange paid with a separate transaction** has one amount and no tax lines. When the order's prices include tax its sales are Unknown.

### Unknown, never 0 and never the price with tax
Reason `TAX_NOT_READ`, and the order is counted:
- `taxesIncluded` is not stored and cannot be proven (below)
- a tax amount is not a plain non-negative number, or not in the shop currency of the order
- the tax is above the line value
- the check below fails

### Shopify's own check
`LineItem.priceAfterAllDiscountsBeforeTaxesSet` is the line after all discounts, without tax and without refunded or removed units. It is a current value, so it does not replace dated sales and refunds. Our line without tax, in the share of the units that are left, must equal it to one cent plus one cent per refund row, and one more when units were removed without a refund. If not, the line is Unknown.

The check is skipped, and the line stays known, when:
- Shopify did not send the value (an API version before 2026-07, or a read without it)
- Shopify counts more units left than were sold less refunded: the two do not speak of the same units.

Refund amounts have their own checks. A refund line's value is worked out by Shopify (its refund input takes no amount for a line):
- more tax went back than the line had: Unknown
- the refund is at least as close to its units' share **without** tax as to their share with it, and still reports tax: then `subtotal` does not hold the tax, the assumption below is wrong, and the line is Unknown. There is no tolerance, so no rounding of a currency or of a split discount hides it.

Where the tax of the refunded units, or the tax the refund reports, is not above two of the currency's smallest units per refund row, the two shares cannot be told apart. Such a line stays known; only that much is at stake.

## An assumption to prove
Shopify does not say whether a refund line's `subtotal` holds the tax when prices include it. We assume it does. No order with tax in its prices has shown it. So it is checked on each store's own refunds before the store is moved over, and on every line afterwards.

## Orders already stored
Shopify sends order totals as they are now, after returns. An old order is known without reading it again only when:
1. its stored tax is 0 and it has no refund and no removed unit. With a refund, 0 can mean "all tax went back".
2. or tax is above 0 and subtotal + shipping + tax = total, to the cent: the tax is on top. Shopify describes the stored subtotal as "includes taxes", so this check is used only after it is confirmed on real order shapes.

Way 2 is not built. For way 1 the refunds are those of the whole order, and the removed units those of the line: without any refund, tax 0 now means every unit still on the order has none.

All others are Unknown until the order history is read from Shopify again. A report never starts that. It is the normal order import, started on purpose before the switch.

## What a merchant sees
Gross sales, discounts and refunds stay as the customer saw them, with a new line that takes the tax out. So every line is Shopify's own amount and they add up:

product sales − discounts − refunds − **VAT in prices** = net sales

- Name in the app: "VAT collected from customers" (`revenue.taxInPrices`). Not "VAT you owe": what is owed also depends on VAT paid on purchases, which Metrico does not know.
- A second figure, `taxCollected`, is named "All VAT customers paid, shipping included". It also holds the VAT in shipping and VAT added on top of prices, so it is another amount. It is information, never subtracted, and a screen never shows the two under one name.
- Shipping charged is shown without tax.
- Payment fees are still worked out on what the customer paid, tax included: that is what the provider charges on.
- The cash forecast keeps the tax in money coming in, with today's note that paying it on is not in it.
- Product costs and ad spend count as they are entered. An expense whose VAT was said counts without it for a business that gets VAT back (docs/VAT.md, "What counts in profit"). Metrico guesses neither.

## Worked examples (14% VAT in the price, a unit costs the customer 114.00, of which 14.00 is tax)

| # | Case | By hand | Net sales |
| --- | --- | --- | --- |
| 1 | 2 units | 228.00 − 28.00 | 200.00 |
| 2 | 2 units, 10% off the whole order | 228.00 − 22.80 = 205.20; tax 25.20 | 180.00 |
| 3 | Case 2, one unit refunded | refund 102.60 with 12.60 tax: 180.00 − 90.00 | 90.00 |
| 4 | Case 2, both units refunded | | 0.00 |
| 5 | Tax on top: 2 units at 100.00, tax 28.00 | nothing comes off | 200.00 |
| 6 | Shipping charged 57.00, 7.00 of it tax | 57.00 − 7.00 | shipping 50.00 |
| 7 | One unit at 99.99, tax 12.28 | 99.99 − 12.28 | 87.71 |
| 8 | Case 1, but the order's tax field was never read | | Unknown, 228.00 is not shown as net |

Case 3 on the statement: 228.00 − 22.80 − 102.60 − 12.60 (25.20 less the 12.60 that went back) = 90.00.
With a unit cost of 60.00 and the returned unit back in stock, case 3 has a profit before ads of 30.00. With the discount rule alone it would show 42.60, the difference being the 12.60 of tax.

## Data
- `Order.taxesIncluded` (null: not read), `OrderLineItem.taxLines` and `priceAfterDiscountsBeforeTax`, `Order.currentShippingTaxAmount` (null: not read). Additive, all nullable.
- An amount of tax always belongs to the prices of the same read. A read without a tax field sets it back to "not read", so an old tax never stands beside a new price, quantity or shipping charge. Only `taxesIncluded` stays, because it never changes for an order. Shopify may refuse a field, or find the query too expensive: the order is then imported without it, and its tax stays "not read".
- The shipping tax of an order with refunds is stored only after all its refunds are read. More than 10 shipping lines on one order or one refund: not read.
- The order import asks for `taxesIncluded`, line `taxLines`, `priceAfterAllDiscountsBeforeTaxesSet` (API 2026-07 and later; an older connection leaves it out and the check is skipped), shipping lines with `taxLines`, and refunded shipping. No new permission from Shopify is needed.

## The switch
Store flag `sales-without-tax`, off by default. Off: every number is what it was. It can only be on together with `order-discount-net`, because the tax belongs to the line after all discounts. It cannot be switched on through the API: Metrico sets it itself, together with `order-discount-net` (`vatSwitchService`, below). Before a store is moved over, two things are checked over its orders of the last 400 days: no more than 1% have unread tax, and no refunded line fails to hold its tax. Cancelled and test orders are left out of both. Even one unread order makes sales and net profit of its period Unknown. `order-discount-net` cannot be switched off while this one is on (409 `ROLLOUT_IN_USE`). Stored profit rows are stamped with the rule and rebuilt as for the discount switch, with reason `RECALCULATING` until then.

### How a store is moved
The worker task `vatSwitch` runs once a day, and a minute after a full order history was read. For every store with a working Shopify connection that is not decided yet:
1. **Its orders were never read, or are being read:** wait.
2. **More than 1% have unread tax:** a store imported before 26 December 2026 reads its order history once more, now with the tax; a failed read is tried again the next day. If the tax is still missing after that, nothing changes and the log says `TAX_NOT_READ` with the counts. A store that lets Metrico read only 60 days of orders stays there until its older orders are out of the 400 days.
3. **A refunded line does not hold its tax:** nothing changes, `REFUNDS_DISAGREE` in the log.
4. Otherwise both switches go on together, with audit entries that name no person.

A row for `sales-without-tax`, on or off, or `order-discount-net` switched off by hand, is a decision: the job never touches that store again. So switching off keeps it off. A new store is moved right after its first import.

The screen says: sales and profit become lower by the VAT, and goals and month targets stay as they were typed. Nothing is recalculated for the merchant: a target of 100,000 typed against sales with VAT is harder to reach afterwards.

- **Reports that are stored or sent never change.** They keep the numbers and the words they had.
- **A comparison never mixes the two.** Both periods are worked out with the rule in force now. Against a stored figure from before the switch (a saved baseline, a past report, a recommendation's result check) the change is null with reason `TAX_RULE_CHANGED`.

## Built that way
- `lineRuleOf` (TypeScript) and `currentLineRuleSql` / `salesWithoutTaxSql` (SQL) are the only readers of the two switches. A failed read throws.
- Stored profit rows (`OrderLineEconomics`) carry `withoutTax`, and `taxNotRead` when that is why a line is Unknown. A trigger drops cached answers and starts the rebuild whoever moves a switch.
- When several reasons apply, the first is given: `RECALCULATING`, `TAX_NOT_READ`, `UNREADABLE_LINES`, `MISSING_COST`.
- Money: `revenue.taxInPrices` and `taxCollected` (all tax customers paid, Shopify's own order tax after returns, never subtracted) are only there with the switch on, and a data-quality note `TAX_NOT_READ` counts the orders. The order screen gets `netTax` per line.
- A cost that is a percentage of sales is taken of the line without tax. A discount in the discount findings is taken without tax too, so its share of the price does not move. What-if starts from a price without VAT and says so.
- The stored figures that are compared later are the results of "did the advice work" for a cut or a raise. When one side counts VAT and the other does not, there is no verdict and `changeUnknownReason` is `TAX_RULE_CHANGED`. Reports, exports and the weekly review work out both periods when they are made.
- Break-even ROAS is compared in the ad decisions, the health score and what-if, each time with Metrico's own ROAS on net sales. Platform ROAS is compared only with orders at their total, and with a target the merchant typed. MER is on net sales, like the break-even.
- The product a customer bought first is still the line that cost the customer most.

Every reader of the line value follows: Money, products, collections, customers, discounts, what-if, break-even, unit margins, findings, exports and the connected AI.

## Not changed
- Order totals from Shopify, purchase events sent to ad platforms, and revenue per region or channel built on totals: they are what customers paid, VAT and shipping included. The average order value, sales and MER are not (docs/CALCULATION_RULES.md).
- Break-even ROAS is on product sales without tax and is compared with Metrico's own ROAS on the same basis. Platform ROAS counts what customers paid, tax included. It stays a separate figure with its own label, and the build checks that no advice, target or colour compares platform ROAS with a break-even that is without tax.

## Decided
1. Until 28 December 2026 order value on the overview and MER kept what customers paid. Changed that day, when Ahmed asked for best practice everywhere: both are without VAT and shipping now (docs/CALCULATION_RULES.md).
2. The statement has the separate line "VAT collected from customers".
3. One note about costs entered with VAT. No guessing.
4. The build starts after expenses are merged. The check of the store's own refunds stands in for a test order with VAT in its prices.
