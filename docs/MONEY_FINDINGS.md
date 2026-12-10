# Money findings, Money MCP tools and one profit rule (AHM-185, 04.7)

## Money findings

Five rules in the Advisor, area `MONEY`. They read the **same Money in & out statement** the Money screen shows (last 30 days against the 30 before) and the merchant's Brain goal, so a finding can never disagree with the screen. They run in the daily findings generation (03:00 store-local) and after a sync, like every other rule. Advice only.

| Rule | Fires when | Silent when |
| --- | --- | --- |
| `money_margin_below_target` | Net margin is below the Brain `targetMarginPercent`. | No target set, net profit not fully KNOWN, or no revenue. |
| `money_shipping_loss_rising` | Shipping costs more than customers pay, the loss grew 20% or more against the previous period (or is new), and it is at least 1% of revenue. | No comparison period, or either shipping figure is not KNOWN. |
| `money_payment_fees_unknown` | 10% or more of the payment-fee lines could not be worked out. | Fees fully known, or under 10% unknown. |
| `money_cost_coverage_low` | Fewer than 80% of sold lines have a product cost. | Coverage 80% or more. |
| `money_cost_outgrowing_revenue` | Product cost, shipping cost, payment fees or ad spend grew 10% or more **and** at least 15 points faster than net revenue (and the rise is at least 1% of revenue). One finding per cost line. | Either period not KNOWN, or no comparison. |

Rules also stay silent below 10 counted orders.

**Margin means net margin**: net profit divided by (net revenue + shipping charged). That is the statement's own revenue base, so the percentage can be checked by hand against the Money screen. This is a choice, not a given: if "target margin" should mean contribution margin before fixed costs, the rule changes in one place (`money-findings.ts`).

A rule never turns an unknown into a number. When profit is not fully known the margin and growth rules stay quiet, and the coverage and payment-fee rules say why.

**Courier modes.** Without a courier the rules run on Shopify-based numbers. With a courier connected they run on the same numbers (courier-confirmed outcomes arrive with project 08), and each draft carries the limitation `COURIER_OUTCOMES_PENDING`. Tests cover both.

**Wiring.** Money lives in the interface layer, above `intelligence`, so it cannot be imported by the generator. `FindingsService.registerSource(source)` lets it plug in; `src/workers.ts` registers `moneyFindingSource` at start-up. A source that fails throws, which fails the whole run, so the last good findings stay instead of being cleared for a source that merely could not be read.

## MCP tools (read-only, `readOnlyHint: true`)

| Tool | Returns |
| --- | --- |
| `metrico_get_money_summary` | The statement for a period: every line with amount, state, coverage, sources; the previous period and the change per line; courier mode; data-quality notes. `days` (1 to 90, default 30) or `from` and `to`; `compare` (default true). |
| `metrico_get_cost_breakdown` | Every cost line with its share of net revenue (null unless both are known). |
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
- User-facing reads (Products, product detail, leaderboard, profitability) call `ensureWindow`, which rebuilds up to 300 stale orders of the window before reading. Snapshots (Advisor, MCP, Product x Ads) never rebuild: they sum rows, so their latency does not grow with the order count. Beyond the budget the rest waits for the sweep and shows Unknown meanwhile.
- The demo database has no worker, so its rows are built once when the demo dataset is seeded.

**Known difference.** `productRevenue` and `refunds` on a product still come from the SQL display estimate. `netProductRevenue` is the statement's own figure whenever every line is known, and the estimate (clamped at zero) otherwise; the estimate never feeds a profit.

## Verification

- Implemented and tested: the five rules in both courier modes, the finding source and generator wiring, the three MCP tools on all protocol versions, the strict contribution rule (unit tests and the updated intelligence tests), and product profit from the canonical per-line rows (AHM-241): it equals the Money statement for the same period, overrides, custom COGS items and exact COGS reversals change it, and stale rows are never shown (`tests/modules/costs/order-line-economics.db.test.ts`).
- Needs real-account verification: that live orders produce findings that match the Money screen.
