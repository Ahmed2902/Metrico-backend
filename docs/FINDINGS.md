# Findings: one evidence layer for every Advisor signal (AHM-175, 03.2)

A **Finding** is one piece of advice about one subject (a campaign, a product, the store). The Advisor, Home and MCP read Findings and nothing else. Findings are advice only: the contract has no field for an action on an external platform.

Status: **Implemented + tested** (unit and DB tests). No provider call is involved.

## Contract

`src/modules/intelligence/findings/finding.types.ts`

| Field | Meaning |
| --- | --- |
| `id` | `fnd_` plus a hash of store, rule and subject. Not of the date or window, so the same condition tomorrow is the same Finding |
| `area` | `ADS`, `PRODUCTS`, `MONEY`, `DELIVERY`, `CUSTOMERS`, `DATA_QUALITY` |
| `ruleId`, `ruleVersion`, `category`, `severity` | From the rule |
| `subject` | `{ type, id, name }`. `id` is null for the whole store |
| `title`, `why` | The rule's title and summary |
| `impact` | `{ amount, low, high, horizonDays, basis, currency, state, score }`, and when read also `kind` and `period` (see What the amounts add up to). `amount` is the decision's expected money at stake when the rule worked it out, otherwise **Unknown (null)**, never estimated or set to 0. `score` is the rule's 0 to 1 ordering score |
| `decision` | Optional, null for rules that give none (see Decisions below) |
| `confidence` | `{ level HIGH/MEDIUM/LOW, score, limitations[] }` |
| `evidence[]` | `{ key, label, value, unit, state, source }`. `state` is `KNOWN`, `PARTIAL` or `UNKNOWN`. A missing number has `value: null` and `UNKNOWN`. Values that depend on partly mapped ad spend or partly known product cost are `PARTIAL` |
| `nextCheck` | What to look at next, in plain words |
| `freshness` | Observation and comparison window plus when it was evaluated |
| `courierMode` | `none` or `bosta`, the courier connection the store had when it was generated |
| `firstSeenAt`, `lastSeenAt` | Real history, kept across days |

## What the amounts add up to

`finding-impact.ts`. The amounts are estimates from the store's own last weeks (sales, ads, costs, stock) and a stated rule; `impact.basis` has the sum in words. They are not a proof. The only proof is what was measured after advice was followed, `trackRecord` on the feed.

Each rule has its own span, so amounts are never added as they are. `impactSummary` on the feed is one figure for the **next 30 days**, over every finding of the list and not only the page:

| `kind` | What it is | In the total |
| --- | --- | --- |
| `EVERY_WEEK` | Goes on until it is dealt with (most rules) | × 30 / 7 |
| `ONE_TIME` | Lost once, over the days the finding looks ahead (stock) | Once; of more than 30 days, only the share in the 30 |
| `TARGET_GAP` | The distance to the merchant's target, or a store-wide cost line or refund share. Its causes are findings of their own | No |
| `CASH` | Money to pay, or tied up in stock | No |

Money that two rules see from two sides counts once, by the larger side: ads on an empty shelf and the sales that shelf misses; discounts by code and in total; a product sold below cost and a price change; the store's checkout and a campaign's. Two findings about one campaign, product or variant also count once. So the total errs to the low side. `notCounted` says how many were left out and why. An amount without a known span is left out, never taken for a month. A Viewer gets no total.

A new rule with an amount is `EVERY_WEEK` unless it is added to the list in `finding-impact.ts`.

## Decisions (AHM-250, project 12)

A finding can carry a `decision`: what to do, to which named entity, by how much, and what it is worth. It is advice only, there is no field for an action on an ad platform. Rows stored before decisions existed read as `decision: null`. The decision lives in the stored JSON body, so it needed no migration.

`src/modules/intelligence/findings/decision.types.ts`

| Field | Meaning |
| --- | --- |
| `action` | `CUT`, `SCALE`, `HOLD`, `RESTOCK`, `FIX_CREATIVE`, `FIX_LANDING`, `FIX_CHECKOUT`, `FILL_COSTS`, `FIX_TRACKING` |
| `target` | `{ type, id, name }`. Defaults to the finding's subject. `id` is null for the whole store |
| `change` | `{ metric, from, to, percent, unit, currency }` or null, for example daily budget 50 to 35 (`percent` -0.3). `percent` is null when either side is unknown or `from` is 0 |
| `moneyAtStake` | `{ low, expected, high, currency, state, horizonDays, basis }`. `low` is the conservative end and is what ranking uses. `UNKNOWN` carries no numbers and `basis` says what is missing. `PARTIAL` means an input was missing and the amount covers only what was measured |
| `because[]` | One `{ domain, summary, evidenceKeys[] }` per contributing domain: `ADS`, `STOCK`, `MARGIN`, `FUNNEL`, `CREATIVE`, `CUSTOMERS`, `TRACKING` |
| `blockedBy[]` | `{ code, message }`, for example product cost missing |
| `reviewAfterDays` | When to check whether it worked |
| `alsoConsidered[]` | Lower-precedence decisions on the same target, kept as a note |

**One decision per entity.** When several rules decide on the same target, the highest precedence keeps the decision: `FIX_TRACKING`, `FILL_COSTS`, `RESTOCK`, `HOLD`, `FIX_CHECKOUT`, `FIX_LANDING`, `FIX_CREATIVE`, `CUT`, `SCALE`. Equal precedence goes to the larger conservative amount, then arrival order. The losing findings stay as ordinary findings (same id, same history) with their decision removed, and appear in the winner's `alsoConsidered`.

A rule gives a decision by returning `decision` on its `RecommendationDraft`, built with `moneyRange`, `unknownMoney` and `changeOf` from `findings/decision.ts`. The registry fills the target and the currency.

## Registry

Each domain registers the rules it owns in `findings/domains/*.findings.ts`: ads, products, money, customers, data quality. `default-registry.ts` composes them. A new domain (delivery, inventory) adds one file and one line.

The rule functions are unchanged. They still return a `RecommendationDraft`. The registry turns that draft into a Finding, so results are the same as before (a test calls the rule, converts it, and checks the draft was not touched). A test also scans `src/modules` for every `ruleId: '...'` and fails if one is not registered, so a new rule cannot ship without a Finding registration. Generated unified rule ids (`unified_campaign_*`, `unified_group_*`, `unified_ad_*`) are matched by prefix.

If a rule produces a result with no registration, generation keeps the rest, logs a warning and records the rule id in `FindingGeneration.lastUnregisteredRules`.

The registry also writes every amount one way: `99541.2 EGP` in a title, reason, action or decision becomes `99,541 EGP`. Under 100 the cents stay. The evidence keeps the exact number.

## Generation and storage

- `FindingsService.build` takes the existing intelligence snapshot, applies the same evidence gate the Advisor already uses (`recommendationHasRequiredEvidence`), and converts what passes.
- `FindingsService.generate` stores the result. A Finding seen again is updated in place and keeps its first-seen time. A Finding that was active and is no longer produced is marked `CLEARED`, not deleted. If it returns it is `ACTIVE` again with the original first-seen time.
- Tables: `Finding` (one row per store and id, full body in `payload`) and `FindingGeneration` (schedule per store). Both have RLS on and client grants revoked, and the Shopify `shop/redact` purge deletes them (tested).

### Schedule

- **Daily:** each store's next 03:00 in its own time zone (`nextDailySyncInstant`, the same helper the other daily jobs use). The worker task is `findings`, and it processes two stores per pass.
- **After a sync:** a database trigger on `SyncRun` (status becomes `SUCCEEDED` or `PARTIAL`) sets `requestedAt` two minutes ahead and wakes the worker. A burst of syncs causes one run. Failed syncs do not request one. No sync code knows about findings.
- **Failure:** the previous Findings stay, and the store retries with a growing delay (5 minutes up to 6 hours).

## Scope notes

- The daily generator covers the rules in the intelligence snapshot (Meta and commerce, store-wide). The unified advertising read takes a provider, account and currency in its request, so it is not part of the daily run. Its rule ids are registered, so `findingRegistry.toFinding(draft, ctx)` converts them for the feed API (AHM-176) when it needs them.
- Subject names come from the same lookup the recommendation lifecycle uses.
- No new rules. Each domain project adds its own through the registry.
- The feed API is AHM-176. MCP resources are AHM-177.

## Owner step

Apply migration `20261217000000_findings` (two tables, two enums, one trigger).

## Product findings from the Products list

Three rules read the same rows as the Products list (`analytics/product-leaderboard/product-findings.ts`): the last 30 complete days against the 30 before. At most five findings per rule, the most expensive first. An Unknown number never raises one.

| Rule | Fires when | Silent when |
| --- | --- | --- |
| `product_sold_at_loss` | Net product revenue is below product cost, on 5 units or more. | A cost or a sale is not known. |
| `product_refunds_high` | The refunded share of units is more than 10 points above the store's, with 20 units sold and 5 refunded. | Fewer units. It says which product, not why. |
| `product_stopped_selling` | 8 units or more in the 30 days before, none in the last 30, the product is active and known to be in stock. | Stock is Unknown or 0, or the product is a draft or archived. |

`product_bought_together` (`commerce/bundle-findings.ts`) reads the pairs of the commerce analysis: 90 days, at least 100 orders read, 10 orders with both products, and 1.5 times more often than by chance. It is raised on the product bought in more orders, when at least 5 of its orders left without the other one; at most three, one per product. It has no amount and no decision: buying together does not prove that offering it sells more.

One decision is kept per product. When a stopped product also qualifies for an ad test (`stock_ads_overstock_push`), checking its page comes first and the ad test is listed as the other option.

## Wording and money audit (AHM-253)

Every `suggestedAction` now names an entity and a number, or starts with a concrete verb. `tests/lint/suggested-action-wording.test.ts` fails if one starts with Inspect, Review, Check, Investigate, Look at, Compare, Consider or Use the unless it is a template carrying computed values. Product-screen copy in `src/modules/commerce` is not a finding and is outside the test.

Amounts are weekly unless the basis says otherwise. An amount that cannot be worked out is Unknown with the reason, never 0.

| Rule | Before | After | Amount at stake |
| --- | --- | --- | --- |
| `inventory_sold_out` | (nothing was said) | "Order N units of X today. An order placed today arrives in about L days." | Days until it arrives × units a day × what a unit leaves. |
| `inventory_stockout_before_restock` | "Reorder now and consider protecting what is left…" | "Order at least N units of X today. Stock runs out on D, K days before an order could arrive." | days empty × units a day × what a unit leaves after product cost. Unknown without a unit margin. |
| `inventory_reorder_now` | "Place a reorder with your supplier…" | "Order at least N units of X by D." | The same, if the order waits the whole safety buffer. |
| `inventory_ads_on_low_stock` | "Protect the stock before scaling…" | "Do not raise spend on ads for X… Order stock today, or cut that spend." | Daily mapped ad spend × days the stock is gone. Unknown while stock still lasts until a reorder could arrive. |
| `inventory_slow_moving_value` | "Review the slow-moving products…" | "Stop reordering A, B, C and run a promotion or bundle to free up N." | Cost tied up in slow stock (cash, not a loss). |
| `storefront_checkout_dropoff_spike` | "Check checkout, payment methods…" | "Test a purchase through checkout now and fix what fails… about N extra orders a week are walking away." | extra orders lost a week × what an order leaves. Low end is half. |
| `storefront_source_sessions_no_purchases` | "Check where this traffic lands…" | "Open the landing page S sends people to and make the offer match the ad…" | weekly sessions × the other sources' conversion × what an order leaves. Low end is half. |
| `money_cost_per_order_above_target` | "Open Ads and start with the campaigns that return the least." | "Take about N a week off the campaigns with the lowest return." | (cost per order − target) × orders, as a week. |
| `money_month_behind_target` | New rule. | "Bring in N a day for the D days left, against about M a day at the current pace…" | Sales missing by the end of the month × what sales left this month before ads. Unknown while a cost is missing. |
| `product_sold_at_loss` | New rule. | "Raise what customers pay for X by at least N a unit… or stop selling it." | The loss of the period, as a week, before shipping, fees and ads. |
| `product_refunds_high` | New rule. | "Ask the last N customers who returned X why, then fix…" | Units refunded above the store's own rate × profit a unit, as a week. |
| `product_stopped_selling` | New rule. | "Open X in your store as a customer and buy it up to the payment step…" | What it earned after product cost in the period before, as a week. |
| `money_margin_below_target` | "Open the Money screen and look at which cost line moved most." | "Bring (cost line) down: it takes N% of net revenue, up from M%." | gap in points × revenue, as a week. |
| `money_shipping_loss_rising` | "Compare what customers pay for shipping with what it costs you…" | "Charge about N more per order for shipping, or renegotiate your courier rate." | the shipping loss, as a week. |
| `money_payment_fees_unknown`, `money_cost_coverage_low` | "Add a fee rule…" / "Add costs for your best-selling products first." | Counts of the lines that have none. | Unknown, and says what to fill in. |
| `money_cost_outgrowing_revenue` | "Check what changed in (cost)…" | "Bring (cost) back in line with sales: it grew N% while revenue moved M%." | extra cost over the revenue pace, as a week. |
| `money_margin_sustained_decline`, `money_ad_cost_share_rising`, `money_product_cost_share_rising` | Open the Money screen / check which campaigns / check for supplier price rises | A named lever with the movement in points. | movement × the latest week's revenue. |
| `cash_runs_low` | New rule | "Ask (supplier) to take the EGP N due D after W." when a supplier payment is due before the shortage, else "Cut ad spend by P% until W: EGP N of the EGP M planned." | What is missing at the lowest week, to zero or to the merchant's own level. Cash missing on a day, not a loss. Only weeks with a known balance are judged; when later ones are unknown it still speaks and says so (`LATER_WEEKS_UNKNOWN`). Silent without a balance, with one older than 14 days, without a known short week, or when the first short week is over 8 weeks away. |
| `purchase_payment_due` | New rule | "Set aside EGP N for (supplier), due D.", "Pay (supplier) EGP N now (was due D)." or both, with late and upcoming money apart. | The unpaid payments that are late or due within 7 days. Cash to pay, not a loss. |
| `expense_payment_late` | New rule. | "Pay them, or mark them paid with the day and the real amount…" One finding per store, without the name of an expense. | The late payments of expenses the merchant marks by hand. Cash to pay, not a loss. Partial when one could not be converted. |
| `price_change_worse` | New rule. | "Consider setting X back from N to M. It makes K less profit a day since the change." | profit lost a day × 7. Low end is half when other things moved in the same days. |
| `refund_rate_deterioration` | "Inspect products and orders driving the increase…" | "List the products with the most refunds and pause ads or promotions on them…" | points above the comparison × order value, as a week. |
| `discount_dependency_deterioration` | "Review promotion mix and contribution…" | "Stop extending or deepening discounts and bring them back toward N%." | extra points × order value, as a week. |
| `returning_customer_deterioration`, `mapping_coverage_degraded` | Review retention offers / review unmapped ads | "Send a win-back offer to customers whose last order was over 30 days ago…" / "Confirm the product for your highest-spend unmapped ads…" | Unknown: needs lifetime value, or the product links. |
| Storefront behaviour rules (cart, checkout, view-to-cart, store, product, landing) | Inspect / Investigate / Review | A fix named per stage with the rates. | Unknown: these read behaviour, not order economics. The two storefront rules above price the same drop. |
| Delivery health (5 rules) | Check the connection… | "Reconnect P and send a test purchase today…", with the counts. Decision `FIX_TRACKING`. | Unknown: a broken signal has no figure of its own. |
| `provider_first_party_purchase_gap` | Review attribution settings… | "Make the two counts agree before trusting either…" Decision `FIX_TRACKING`. | Unknown. |
| `ads_roas_sustained_decline`, `ads_cost_per_purchase_sustained_rise` | Look at which campaigns / check audience saturation | "Hold budgets where they are and cut the campaigns on the Ads page below break-even…" | Unknown: platform revenue, not profit. Per-campaign profit is on the Ads page (AHM-251). |
| Customer rules (4) | Look at / compare | A named test or follow-up with the numbers. | Not priced here. |
| Legacy Meta rules (`campaign_efficiency_deterioration`, `creative_fatigue_symptoms`, `underexposed_commerce_winner`, `paid_commerce_exposure_mismatch`, `provider_roas_margin_trap`, `inventory_spend_conflict`, `shared_exposure_inventory_conflict`, `unified_*`) | Review / investigate / consider | "Hold this campaign's budget where it is…", "Cut the ad spend mapped to this product…", and so on, with the numbers each rule already has. | Not priced here. The ad rules from AHM-251 price campaigns. |

Rule ids and finding keys are unchanged: the same condition updates the same row.
