# Money findings, Money MCP tools and one profit rule (AHM-185, 04.7)

## Money findings

Five rules in the Advisor, area `MONEY`. They read the **same Money in & out statement** the Money screen shows (last 30 days against the 30 before) and the merchant's Brain goal, so a finding can never disagree with the screen. They run in the daily findings generation (03:00 store-local) and after a sync, like every other rule. Advice only.

| Rule | Fires when | Silent when |
| --- | --- | --- |
| `money_cost_per_order_above_target` | Ad spend per order is more than 10% above the Brain `targetCostPerOrder`. | No target set, ad spend not fully KNOWN, or fewer than 20 orders. |
| `money_month_behind_target` | The month pace of the Home card is BEHIND the Brain `monthlyRevenueTarget` (more than 3% under it) after 7 full days. | No target set, the projection is Unknown, or the last day of the month. |
| `money_margin_below_target` | Net margin is below the Brain `targetMarginPercent`. | No target set, net profit not fully KNOWN, or no revenue. |
| `money_shipping_loss_rising` | Shipping costs more than customers pay, the loss grew 20% or more against the previous period (or is new), and it is at least 1% of revenue. | No comparison period, or either shipping figure is not KNOWN. |
| `money_payment_fees_unknown` | 10% or more of the payment-fee lines could not be worked out. | Fees fully known, or under 10% unknown. |
| `money_cost_coverage_low` | Fewer than 80% of sold lines have a product cost. | Coverage 80% or more. |
| `money_cost_outgrowing_revenue` | Product cost, shipping cost, payment fees or ad spend grew 10% or more **and** at least 15 points faster than net revenue (and the rise is at least 1% of revenue). One finding per cost line. | Either period not KNOWN, or no comparison. |

Rules also stay silent below 10 counted orders.

**Margin means net margin**: net profit divided by (net revenue + shipping charged). That is the statement's own revenue base, so the percentage can be checked by hand against the Money screen. This is a choice, not a given: if "target margin" should mean contribution margin before fixed costs, the rule changes in one place (`money-findings.ts`).

A rule never turns an unknown into a number. When profit is not fully known the margin and growth rules stay quiet, and the coverage and payment-fee rules say why.

**Courier modes.** Without a courier the rules run on Shopify-based numbers. With a courier connected they run on delivered orders (docs/COURIER_PROFIT.md). Counted by order placed, each draft carries the limitation `COURIER_OUTCOMES_PENDING`. Tests cover both.

**Wiring.** Money lives in the interface layer, above `intelligence`, so it cannot be imported by the generator. `FindingsService.registerSource(source)` lets it plug in; `src/workers.ts` registers `moneyFindingSource` at start-up. A source that fails throws, which fails the whole run, so the last good findings stay instead of being cleared for a source that merely could not be read.

## The campaigns named with the cost per order

`money_cost_per_order_above_target` names up to two running campaigns with the lowest return their platform reports, worst first. A campaign is named only when it is in the store's currency, took at least 5% of the spend and its platform reports a return; a store with one campaign gets no name. When the campaigns cannot be read the advice stays without names.

## Why net profit moved

With `compare=true`, `GET /business-performance/money` returns `comparison.why`: a list of plain sentences. First the change in net profit, then up to three parts that moved it most, then the largest part that worked against it. The parts are the statement's own lines, so it says what moved and never a cause. With a cost missing it says which one and gives the known parts instead of the change. The list is empty when nothing moved.

## Price changes after which profit is lower

`price_change_worse` (area `MONEY`, module `business-performance`) reads the same results as `GET /business-performance/price-changes`.

| Fires when | Silent when |
| --- | --- |
| The latest price change of a variant in the last 60 days has the verdict `WORSE`, and the variant still sells at the new price. At most five a run, the largest loss first, out of the newest 500 changes. | Any other verdict (too early, too few sales, unknown cost, no clear change), the price has changed again, or the variant was deleted. |

The suggestion names the variant, both prices and the profit lost per day. It never says the price was the reason: the limitation `PRICE_IS_NOT_PROVEN_CAUSE` is always there. When other things moved in the same days (ad spend, stock-outs, discounts, another price change, store demand) they are listed, the amount is `PARTIAL` and its low end is half. The decision is `HOLD` on the variant, with the price change as a number; Metrico never changes a price. One decision is kept per variant, so a reorder of the same variant keeps the decision and lists this one under `alsoConsidered`; the finding itself stays.

**How a price change is recorded.** A trigger on `ProductVariant` writes `VariantPriceChange` for every path that saves a variant. First sight, the same price, a price that was or becomes unknown, a variant coming back from deletion and an older Shopify update are not changes. The bulk upsert also refuses to overwrite a row with data Shopify updated earlier. `VariantPriceRecording` holds since when a store is recorded. Older changes are read from online store orders, when a price held for at least three orders on two days. Two kinds of change are not reported, because their date or the price itself is not certain: more than three days without an order between the old and the new price (it changed on an unknown day in between), and an order at the old price again within seven days (both prices were in use). After such an order the new price stays unreported when it settles within the next seven days: it began before that order, on a day that is not certain. No other comparison runs across those days, unless Shopify recorded the same change of price inside the days without an order, because then its day is known. The day recording started belongs to the changes read from orders, unless Shopify recorded the same one.

**Verdict.** 7, 14, 21 or 28 complete store days on each side of the day of the change, so every weekday counts the same on both sides. Another price change cuts the window first, then it is cut to whole weeks, always from the far ends: both sides stay next to the day of the change. `TOO_EARLY` under 7 days. `NOT_ENOUGH_SALES` under 5 days on sale on a side or 20 units in all. `COST_UNKNOWN` when a cost or a refund value is missing, or the line economics are not ready. `NO_CLEAR_CHANGE` when profit per day moved less than 10% (the message says "about the same"), or less than two standard errors of the difference (the message says it is too small to be sure), or when a better result is not settled yet. The thresholds are in `PRICE_CHANGE_CONFIG` (`price-changes.ts`).

**How often a verdict is wrong by chance.** The standard error takes the units of each side as a Poisson count. With two of them, a price change without any effect gets `BETTER` or `WORSE` in about 4% to 5% of the judged cases, with 10, 20, 50 or 150 units on each side (a seeded simulation in `price-changes.verdict.test.ts` keeps it at 7% or less). Several units in one order are not separate decisions, so a product mostly bought in larger quantities can be wrong more often.

**A better result that is not settled yet.** Recent orders have had less time to be cancelled or refunded than the ones before the change, which makes the side after look better. While its last day is less than 21 days old (`settleDays`), `BETTER` must also hold after this:

1. Share = units ordered before the change that were cancelled or refunded, divided by all units ordered there, cancelled orders included.
2. Expected losses after = that share of all units ordered after the change.
3. Take off the expected losses that have not been cancelled or refunded yet, never less than zero, at the profit per unit of that side, and compare again (10% and two standard errors).

With a courier, units of a parcel that was refused, could not be delivered or is on its way back count as lost too, on both sides, each unit once. Parcels already back after the change but not yet cancelled or refunded in Shopify are still inside its profit, so they are always taken off. If nothing was ordered before the change the share is unknown, so the result waits until it is settled. Example: before, 10 units ordered a day, 2 cancelled, EGP 10 profit a unit: EGP 80 a day and a share of 20%. After, 10 a day with none cancelled yet: EGP 100 a day. With 20% still to lose it is EGP 80, so the verdict is `NO_CLEAR_CHANGE`. The figures shown stay the real ones and the message says that recent orders can still be cancelled or refunded. `WORSE` needs no such check, because later losses only lower the side after.

**What counts as a day on sale.** A day it sold on always counts, even when it ended the day without stock. A variant that keeps selling at zero stock (`CONTINUE`) loses no day to stock; the policy is today's, Shopify keeps no history of it. Days after the variant was deleted do not count.

**What is unknown.** A refund with money but no line makes every variant of that order unknown (REV-09), and an order with a refund newer than its stored costs is still being prepared.

**What else moved.** Ad spend is left out, not read as zero, unless every ad account with an ad for the product has results from the first day of the window on, written after its last day ended, all in the store currency. An account whose first ad results fall inside the window is therefore left out too. Spend of ads deleted since is included while their product mapping exists; Google's automatic landing-page mappings end when an ad is deleted, so that spend is not. Store demand is compared only over days from the store's first synced order on, and needs seven of them before the change.

**Not covered.** The guard against older data protects the variant row. Its options and its inventory item are still written by whichever sync saves last.

**Courier modes.** The numbers are the same in both. Without a courier sales are assumed at order creation. With one, a refused parcel still counts as sold until Shopify shows it as cancelled or refunded, and `courier.note` says so.

This read never rebuilds line economics (like the other snapshots below): an order without a current row makes profit unknown until the sweep has done it.

## MCP tools (read-only, `readOnlyHint: true`)

| Tool | Returns |
| --- | --- |
| `metrico_get_money_summary` | The statement for a period: every line with amount, state, coverage, sources; the previous period and the change per line; courier mode; data-quality notes. `days` (1 to 90, default 30) or `from` and `to`; `compare` (default true). |
| `metrico_get_cost_breakdown` | Every cost line with its share of net revenue (null unless both are known). |
| `metrico_get_price_changes` | Sales and profit before and after each price change, what else moved, and a verdict. `days` (7 to 365, default 90), `productId`, `page`, `limit`. |
| `metrico_get_cost_coverage` | Share of lines, fees and shipping costs that are known, plus units and orders with a known product cost. |

They call the Money service directly, so the numbers are the screen's numbers. Listed on every supported protocol version; tests cover modern 2026-07-28 and legacy 2025-11-25, 2025-06-18 and 2025-03-26.

## One rule for product-level profit

Before this change, five product-level paths showed a profit once 80% of units had a cost. That counted the other 20% as free, so a guess looked like a measurement. Now `analytics-core/metrics/product-contribution.ts` holds one rule: **a product's contribution is Unknown (null) unless every cost-relevant unit has a cost**, and the coverage is reported beside it. The 80% constants are gone; every site uses `REQUIRED_COST_COVERAGE`.

Sites changed: `analytics-core` (`analytics.metrics.ts`, `commerce-analytics.service.ts`), `intelligence` (`intelligence.metrics.ts`, `intelligence.rules.ts`, `intelligence.helpers.ts`, `product-ads.helpers.ts`) and `analytics` (`product-leaderboard.service.ts`). The margin-trap rule now needs full coverage too.

### Product profit comes from the canonical per-line economics (AHM-241)

Every product-level path now reads the same per-line figures the Money statement adds up, so a product's profit cannot disagree with the statement.

**What is stored.** `OrderLineEconomics` holds one row per sold order line: `revenueNet` (after discounts, minus exact refunds, ex tax) and `cogsNet` (unit COGS net of restock, courier-return and cancellation reversals, plus the line's custom COGS items). Both come from `resolveLineEconomics` and the cost resolver, the code the statement uses. `null` means Unknown, never zero. Per-order custom costs (a box per order) cannot be placed on one product, so they stay at order level, as in the statement.

**Who reads it** (a plain `SUM` over rows, no resolver run):

| Path | Reads rows through |
| --- | --- |
| Products list and detail, profitability base (`analytics-core`) | `getProductEconomicsAggregates` SQL, and `readLineEconomicsFacts` for the row-based paths (`aggregateProducts`) |
| Product leaderboard (`analytics`) | `getProductEconomicsAggregates` |
| Product x Ads (`intelligence/product-ads`) | `getProductEconomicsAggregates` |
| Advisor and MCP snapshot evidence (`intelligence`) | `getProductEvidenceAggregates` SQL |

`productEconomics()` in `product-contribution.ts` is the one rule: contribution is known only when every sold unit has a cost **and** every line's net revenue is known; otherwise it is null and the coverage says why. A line with no current row counts as not covered, never as free.

**Keeping rows current.**
- `OrderLineEconomicsService.sweep` (worker task `productEconomics`) rebuilds orders whose rows are missing or older than the order, its newest refund, or the last cost change that reaches the order. Order, line and refund writes signal it (statement triggers, due in 30 seconds so a sync batch builds once); cost edits signal it too.
- Metrico overrides and custom cost items mark `ProductEconomicsState` (`costsChangedAt`, and `costsAffectedFrom`, the earliest order time the change reaches; it only moves earlier). Rows computed before the change are hidden at once, so the profit shows Unknown rather than the old figure until the rebuild. A new Shopify cost version only starts now, so it cannot change an order already placed and is not tracked.
- Each row says which line rule it was worked out with (`discountNet`). A row is current only when that equals the store's `order-discount-net` switch ([ORDER_DISCOUNTS.md](ORDER_DISCOUNTS.md)), so a switch, on or off, hides every row of that store at once without touching one. A trigger on `StoreFeatureFlag` drops the store's cached answers and makes the sweep due now; the store's data revision moves again as its rows are replaced. The sweep reaches back 400 days; an older order is rebuilt when a report reads it.
- User-facing reads (Products, product detail, leaderboard, profitability) call `ensureWindow`, which rebuilds up to 300 stale orders of the window before reading. Snapshots (Advisor, MCP, Product x Ads) never rebuild: they sum rows, so their latency does not grow with the order count. Beyond the budget the rest waits for the sweep and shows Unknown meanwhile.
- The demo database has no worker, so its rows are built once when the demo dataset is seeded.

**Break-even** (`break-even.repository.ts`) counts the rows that wait instead of leaving them out: while one waits after a switch, every product's break-even is Unknown (`RECALCULATING`), because return loss is shared over all of them. With the switch on, a product with a line that cannot be read is Unknown too (`UNREADABLE_LINES`), and so is the ROAS of an ad that such an order is credited to. The discount-code finding counts unreadable lines as unknown and does not ask for a cost because of them.

**Known difference.** `productRevenue` and `refunds` on a product still come from the SQL display estimate. `netProductRevenue` is the statement's own figure whenever every line is known, and the estimate (clamped at zero) otherwise; the estimate never feeds a profit.

## Verification

- Implemented and tested: the five rules in both courier modes, the finding source and generator wiring, the three MCP tools on all protocol versions, the strict contribution rule (unit tests and the updated intelligence tests), and product profit from the canonical per-line rows (AHM-241): it equals the Money statement for the same period, overrides, custom COGS items and exact COGS reversals change it, and stale rows are never shown (`tests/modules/costs/order-line-economics.db.test.ts`).
- Needs real-account verification: that live orders produce findings that match the Money screen.
