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

### Not done: these paths still read their own cost inputs

Search used (`rawCogs`, `costAt`, `MIN_COST_COVERAGE`, `contributionBeforeAds` in `src`): five paths still compute product-level contribution from the **variant cost table only** (SQL `raw_cogs` and `costAt`). They do not yet see Metrico cost overrides, custom COGS items, or exact COGS reversals, which the Money statement does. So a product's contribution here can differ from the Money statement's cost for the same product. The strict rule makes them safe (never a guessed profit); it does not make them identical. Feeding them from the canonical per-line economics needs a per-product read of resolved order costs (the statement reads up to 20,000 orders), which is too heavy to run inside every intelligence snapshot without a cache. That is tracked as a follow-up issue rather than done here.

Acceptance criterion 1 ("no remaining code path computes profit outside the canonical facts") is therefore **not fully met**.

## Verification

- Implemented and tested: the five rules in both courier modes, the finding source and generator wiring, the three MCP tools on all protocol versions, the strict contribution rule (unit tests and the updated intelligence tests).
- Needs real-account verification: that live orders produce findings that match the Money screen.
