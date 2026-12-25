# Line value after all discounts

Contract v1.3. AHM-183 decides that order-level discounts are allocated to lines as Shopify allocates them.

## Why
Shopify's `LineItem.discountedTotalSet` and `totalDiscountSet` do not include order-level discounts. `discountAllocations` holds every discount given to the line, refunded and removed units included. Reading `discountedTotal` as the final value makes revenue and profit too high on an order with a whole-order discount.

## The rule
Net line value = `originalTotal` minus the sum of the allocations, in shop money. One TypeScript function and one SQL fragment, tested against each other on the same cases. Nothing else works it out.

It is unknown (null), never 0 and never the old value, when:
- `originalTotal` is missing or negative
- the allocations are missing or not a list
- an amount is not a plain, non-negative number, or its currency is not the shop currency of the order (`Order.currencyCode`; the customer's currency is not compared)
- the sum is above `originalTotal`
- the list is empty although `totalDiscount` is above 0 or `discountedTotal` is below `originalTotal`

Gross minus discounts minus refunds is always the net.

Shipping discounts are not line allocations and are not part of this rule. Shipping charged already has them taken off: it is Shopify's `currentShippingPriceSet`, "the current shipping price after applying refunds and discounts".

## Refunds: an assumption
Shopify describes a refund line's subtotal only as "the subtotal price of a refunded line item". We assume that the order discount is already taken off it. It lives in one place in the code.

What was seen, on 25 December 2026: Shopify's **calculation** for a refund (`suggestedRefund`, the same `RefundLineItem` type that is imported), not a stored refund. Order #1029 of the test store: A 3 x 33.33 and B 2 x 20.01 with 10.00 off the whole order, no tax. Shopify gave A 7.15 and B 2.85 of the discount. Its refund of 1 of A and both of B had subtotals 30.95 and 37.17 (68.12 together) with prices 33.33 and 20.01; all 3 of A gave 92.84. So the subtotal is after the whole-order discount.

A partial refund rests on that calculation alone: nothing on the line can show the assumption wrong there.

Possible follow-up, not built: Shopify's `priceAfterAllDiscountsBeforeTaxesSet` is its value of the units that are left (92.84 for A, about 61.89 after one is refunded), so our value of those units could be compared with it on a partly refunded line.
- All units refunded, and the refund differs from the net value by at most one cent per refund row, up or down: rounding. The line comes to exactly 0.
- A refund above the net value by more than that, for all units or for some: unknown (`UNREADABLE_LINES`), and counted in `unknownRevenueLines`. It is not capped: this is the very case that would prove the assumption wrong, so it must stay visible.

## The switch
Store flag `order-discount-net`, off by default. It cannot be switched on through the API: Metrico sets it itself (docs/SALES_WITHOUT_TAX.md). Off: every number is what it was. On: every reader below uses the rule. A half-switched store would show two different revenues, so no reader has its own switch.

After a switch, on or off, the stored profit rows of that store are rebuilt in the background right away. Until a row is rebuilt its profit is unknown with reason `RECALCULATING`, never the old number. Break-even and the ads advice say unknown too and never mix old and new rows: one waiting row makes break-even unknown for the whole store, because return losses are shared over all products. Orders older than 400 days are rebuilt when a report reads them, not in the background.

Switch a store on only when every API and worker instance runs this code. Before going back to earlier code, switch every store off and wait for the rebuild: earlier code ignores the stamp and would add old and new rows together.

## Answers
Only these change. With the flag off the values are the same as before; the new fields are always sent.

- **Reason for a null amount**: `MISSING_COST`, `UNREADABLE_LINES` or `RECALCULATING`. When more than one applies: `RECALCULATING`, then `UNREADABLE_LINES`, then `MISSING_COST`. It sits beside the values, so inside `current` and `comparison` where a row has them, as `unknownReasons`, with only the null fields in it, `{}` when there are none: `{ netProductRevenue: "UNREADABLE_LINES", contributionBeforeAds: "RECALCULATING" }`. Same shape on leaderboard rows, `costs/returns/products` rows, and `current.commerce` and `current.intelligence` of Product x Ads.
- **`breakEvenRoas.reason`** keeps `COST_OR_REVENUE_UNKNOWN` for a missing cost and its other codes; an unreadable line gives `UNREADABLE_LINES`, a rebuild gives `RECALCULATING`.
- **`unknownRevenueLines`**: how many lines could not be read, beside every total built from lines. The total itself is null when it is above 0.
- **`recalculating`**: per product row, beside its values (inside `current` and `comparison`), and once for the answer when any row is. Revenue is worked out live and does not wait; only profit does.
- **Products list, leaderboard, product detail and daily chart, collections, Product x Ads**: `productRevenue`, `netProductRevenue` and what follows from them (margin, share, percent change) can be null.
- **Leaderboard**: `totals: { netProductRevenue: number|null, reason: string|null, unknownRevenueLines: number, recalculating: boolean }` over the whole filter, not only the rows sent. The screen no longer adds up its rows.
- **`costs/returns/products`** (`netRevenue`, `netRevenueKnownSubtotal`, `revenueStatus`) follows the same flag: it is on one page with the leaderboard. It sends `totals: { netRevenue: number|null, netRevenueKnownSubtotal: number|null, unknownRevenueLines: number, netCogs: number|null, netCogsKnownSubtotal: number|null, unknownCostLines: number, currency: string|null, mixedCurrencies: boolean }` over every product. With mixed currencies the amounts are null: they are not added. It is worked out live, so it is never `RECALCULATING`.
- **Overview top products**: `netRevenue` can be null; such a product sorts last.
- **Order detail**: `netTotal` per line is always sent. Flag off: today's value. On: after all discounts, null when unreadable. `netDiscount` per line is `originalTotal` minus `netTotal`, null when either is, so price, discount and net add up on screen. The raw Shopify fields stay.
- **Customers by first product**: customers whose first product cannot be decided are one group with `key: null`, `label: "First product not known"` and `reason: "UNREADABLE_LINES"`, so nobody disappears. Every other group has `reason: null`. Findings never recommend this group.
- **Product sales read**: `grossSales` and `netSales` can be null.
- **Commerce evaluation** (Advisor): its amounts cannot be null. With an unreadable line they are the known part, `readiness.complete` is false with a reason, and no finding is given.
- **Discount findings, what-if and unit margins**: a cost ratio, price per order or ROAS is never worked out from the readable part of the revenue. While rows wait, a variant or a discount code with a waiting line gives nothing.
- **Money in & out**: same shape, `PARTIAL` with `knownAmount`.

## Not changed
- Purchase events sent to ad platforms, and Shopify's own order totals.
- Tax: whether revenue includes VAT is an open question.
- Units removed from an order without a refund: Money keeps their revenue. The products list, leaderboard and product detail follow Money once the stored rows are there, and leave the units out before that; collections, the overview and the product sales read always leave them out. So for such an order revenue can move after a rebuild and differ between these screens, and a row's `refunds` then does not explain its net. It was so before this rule and is its own item.
