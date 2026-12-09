# Advisor feed API (AHM-176, 03.3)

The API behind the Advisor and Home "Needs attention". It reads the stored Findings (AHM-175), ranks them for this merchant using the Business Brain (AHM-174), and keeps each finding's status.

Status: **Implemented + tested** (unit, DB and route tests). No provider call is involved.

All endpoints are under `/v1/stores/:storeId/findings`. Any member can read and change a finding's status. Only owners and admins close the courier prompt. An active subscription is required.

| Method and path | Purpose |
| --- | --- |
| `GET /?area=&status=&page=&pageSize=` | The ranked feed |
| `GET /:findingId` | One finding with all its evidence, status history and context |
| `POST /:findingId/status` | Change status. Body `{ status, reason?, note?, snoozedUntil? }` |
| `POST /courier-prompt/dismiss` | Close "Connect a courier" for good (owner or admin) |

## Feed

- `area`: `ADS`, `PRODUCTS`, `MONEY`, `DELIVERY`, `CUSTOMERS`, `DATA_QUALITY`.
- `status`: `OPEN` (default, New and Seen), `ALL`, or one of `NEW`, `SEEN`, `DONE`, `DISMISSED`, `SNOOZED`, `RESOLVED`.
- `page` from 1, `pageSize` 1 to 50 (default 20).
- Response: `{ page, pageSize, total, items, counts, courierMode, context }`.
  - `counts` is the number of findings per status inside the chosen area, for tabs.
  - `context` is `{ goals, rules, seasons }` from the Brain: the goals (or null when none is set), all rules, and seasons that are running now or start within 14 days.
- Each item has `kind: 'FINDING'`, the Finding fields without the evidence list (`evidenceCount` instead), `status`, `resolvedAt`, `seasonIds` (seasons overlapping the finding's observation window) and `rank`.
- The evidence list comes from `GET /:findingId`.

## Ranking

Impact first, then confidence, then severity, then id (so the order is stable).

- `rank.impactScore` is the rule's own 0 to 1 score.
- Goals raise it. A boost is added only when the goal is set **and** the evidence is known:
  - ROAS below `targetRoas` (+0.25).
  - Cost per order above `targetCostPerOrder` (+0.20), compared only in the store currency.
  - A margin-trap finding (contribution after ads at or below zero) when `targetMarginPercent` is set (+0.30).
  - Total boost at most 0.4, score at most 1.
- Every boost comes with a plain-language reason in `rank.reasons`, so the screen can say why something ranks high.
- With no goals, or when none applies, the order is impact then confidence. `monthlyRevenueTarget` is not used for ranking yet because no rule is tied to it.

## Status

`NEW`, `SEEN`, `DONE`, `DISMISSED` (needs a `reason`: `NOT_RELEVANT`, `ALREADY_HANDLED`, `DISAGREE`, `OTHER`; optional `note`), `SNOOZED` (needs `snoozedUntil`, in the future, at most 365 days).

- A snooze that has run out shows the finding as `NEW` again.
- A finding that clears by itself is `RESOLVED`. That is derived, never set by a person, and a resolved finding cannot be changed (`409 FINDING_RESOLVED`).
- A `DONE` finding whose condition comes back returns to `NEW`, and the history says the system did it. A dismissed or snoozed one stays as the person left it.
- Every change writes an audit row: who (null for the system), when, from, to, reason, note, snooze date. `GET /:findingId` returns it as `history`, newest first.
- Another store's finding id is `404`, never a leak.

## With and without a courier

- Without a courier, the feed ends with one item `{ kind: 'COURIER_PROMPT', title: 'Connect a courier to see delivery findings', dismissible: true }`. It shows only for `OPEN`, `NEW` or `ALL` status, and for no area or `DELIVERY`. `POST /courier-prompt/dismiss` closes it for good for the store.
- Courier-only rules (`requiresCourier` on the registry entry) never run without a courier, and findings they made earlier are hidden at once if the courier is disconnected. No courier-only rule exists yet. The delivery projects add them.

## Decision on the existing lifecycle

`RecommendationLifecycle` is keyed by occurrence (rule, entity and the observation window), so its state resets whenever the window moves. A status for the feed has to survive that, so it lives on the stable Finding. The existing lifecycle table and its endpoints are left as they are for the current recommendations screen.

## Owner step

Apply migration `20261218000000_finding_status` (columns on `Finding`, one table, two enums). This branch also contains the Business Brain (#278) and Findings (#279) work, which the feed needs.

## Empty feed, courier note and first run

- The "connect a courier" prompt is a note, not a finding. It stays in `items` (last) but is **not** counted in `total`, so a store with no courier and nothing to flag has `total: 0`. The Advisor is fully usable without a courier.
- `generation` says whether findings have been generated yet: `{ status, lastSucceededAt }`. When `lastSucceededAt` is null the first run has not finished; reading the feed asks for one, so the first visit starts it instead of waiting for the daily run. Show "Checking your store" rather than "all clear" in that case.

## Top recommendations (AHM-252)

`GET /v1/stores/:storeId/findings/top?limit=5` (limit 1 to 10, default 5) returns the decisions that matter most, for the Home card. MCP tool: `metrico_get_top_recommendations` (same list; `limit` the same).

- **Which findings:** open (New or Seen; not dismissed, done, snoozed or resolved) and carrying a `decision`. The generator already keeps one decision per entity (precedence in `docs/FINDINGS.md`).
- **Order:** priced decisions in the store currency by `decision.moneyAtStake.low` (the conservative end), highest first; then priced decisions in any other currency, one currency at a time (amounts in different currencies are never compared or added); then decisions that cannot be priced yet, by severity then confidence. Ties break on confidence, severity, then id.
- **Each item:** `rank`, `pricing` (`PRICED` or `UNPRICED`), `rankReason` (for example "Ranked first: at least 900 EGP a week at stake, medium confidence."; an unpriced item says "can't price this yet") and `finding` (the same summary the feed returns, including `decision`).
- **Viewers:** the same rule as the feed: findings about money are not returned at all. The rest keep their action and target; every amount in `decision`, `impact` and `rankReason` is removed. The MCP tool is money-only, so a Viewer's AI client is refused.

## Did the advice work (AHM-254)

When a merchant marks a **CUT**, **SCALE** or **RESTOCK** decision as Done, Metrico remembers what the numbers looked like and checks again once the review date has passed. Other actions are not measured.

- **Baseline.** On the change to Done a row is written to `FindingOutcome` with the numbers for the days before: the same number of days as the result window, from 7 to 28 (the decision's `reviewAfterDays`, default 7). The Done day is left out of both windows. Marking Done again while a review is waiting does not add a row; marking it Done again after the review starts a new one. If the numbers cannot be read, the row is still written and the review will say it cannot judge.
- **Review.** The daily maintenance run reads the same numbers for the days after, on the first store-local day the whole window is complete, and writes the verdict. A review that cannot read its numbers retries daily and is closed as inconclusive after two weeks.
- **Numbers read.** CUT and SCALE: the campaign's spend, Metrico-credited orders and return, break-even return and profit after ads, plus profit after ads and return across all the store's campaigns (needs at least half of the spend to have a known return and margin). RESTOCK: units sold, days with stock captured, days with nothing available (from the daily stock snapshots).
- **Verdicts.**
  - CUT: spend fell at least 10%. `WORKED` if profit after ads across all campaigns held or rose (within 5% of earlier spend) and the credited return held (within 2%). `DID_NOT_WORK` if profit fell by more.
  - SCALE: spend rose at least 5%. `WORKED` if the credited return stayed within 15% of before and profit after ads rose. `DID_NOT_WORK` if the return fell more, or profit did not rise.
  - RESTOCK: `WORKED` if it was never out of stock on the days captured and units sold stayed within 10%. `DID_NOT_WORK` if it ran out on any day.
  - `INCONCLUSIVE` when the advice does not look followed (spend did not move), when a number is Unknown (costs missing), when stock was captured on fewer than half the days, when another decision on the same target was marked Done in the period, or when the campaign was edited again more than two days after the decision. The summary says which.
- **Where it shows.** Every finding in the feed, in `top` and in the detail carries `outcome`: `null` until a decision is marked Done, then `{ verdict, action, summary, doneOn, reviewOn, measuredAt, before: { window, values, currency }, after }`. `verdict` is `PENDING` until the review has run, and `after` is `null` until then.
- **Viewers.** CUT and SCALE outcomes carry spend and profit, so they are `null` for the Viewer role. A RESTOCK outcome is units only and stays.
- **Retention.** Numbers only, no personal data. Rows are deleted with their finding and their store.

## Tracking-trust gate and discount rule (AHM-255)

**Gate.** Before the ads decision source emits a CUT or SCALE, it asks `AdviceTrustService` whether the numbers can be trusted for that provider. The answer is TRUSTED, DEGRADED or UNTRUSTED, with reason codes.

- UNTRUSTED (ad account needs reconnecting, pixel unavailable or its rollup failing, or too few orders reach us in the last 7 days): CUT and SCALE for that provider are dropped and counted in `heldDecisions`. FILL_COSTS is kept. One `ads_tracking_untrusted` finding with a FIX_TRACKING decision is emitted, targeting `AD_ACCOUNT:<provider>`. It carries no money amounts.
- DEGRADED (stale sync, stale pixel, some failures or late deliveries): decisions stay, confidence drops and a TRACKING_DEGRADED limitation is added.
- Unknown delivery health counts as trusted and sets `deliveryKnown: false`. It never lowers confidence.
- The delivery-health FIX_TRACKING finding uses the same target, so precedence keeps one card per provider.

**Discount rule.** `margin_discount_below_break_even` looks at the last 28 days of orders that used exactly one discount code, grouped by code and product (at least 10 orders). When the code loses money, or earns less per order than the blended ad cost per order, it recommends HOLD with the deepest discount that still works, or "stop offering" when none does. Weekly money is PARTIAL when the variable-cost ratio is unknown. When fewer than 80% of lines have a known cost, `margin_discount_costs_unknown` asks for costs instead (FILL_COSTS, unknown money). Automatic discounts and multi-code orders are not covered.

## Stock read with ad spend (AHM-258)

The `stock-ads` module reads each campaign's spend by product (the same ad links break-even uses: an ad with several products shares its spend evenly, an ad with no confident product is "unmapped") and each product's stock (the Inventory forecast, valuation and unit margin). A product's stock is Unknown, with the reason, unless a variant has a trusted forecast (a real forecast, at least 10 units sold in 28 days, a confidence above LOW). All five rules are area ADS, so Viewers do not see them. A product takes part in a campaign's stock rules only from 25% of the campaign's spend.

| Rule | Decision | Target | Fires when |
| --- | --- | --- | --- |
| `stock_ads_run_out_before_restock` | CUT | the campaign | A product behind the campaign will run out before an order placed today could arrive. The cut is the share of spend that matches the shortage, between 10% and the usual 50% cap. Money is the spend that would land on an empty shelf (daily spend × the product's share × days empty); the low end is what the suggested cut recovers. |
| `stock_ads_scale_blocked` | HOLD | the campaign | The campaign passes `ads_headroom_above_break_even`, and the extra orders its suggested raise brings (extra daily spend ÷ cost per credited order × the product's share, at 1 unit per order) would use the stock up before a reorder could arrive. Shows units to order. Money is the extra spend that would land on an empty shelf, always Partial because units per order is assumed. |
| `stock_ads_stock_unknown` | HOLD | the campaign | The campaign passes the headroom rule, but a product behind it has no trusted stock or pace. Money Unknown; asks for tracked stock and a saved lead time. |
| `stock_ads_wrong_product_pushed` | HOLD | the lead product | A product with at least half the campaign's spend is at risk of running out, while another product with at least 10% of the spend has twice the lead time plus buffer in cover and leaves more per unit. Both margins must be known. Money Unknown: what the other product earns depends on how its shoppers convert. |
| `stock_ads_overstock_push` | SCALE | the product | A product among the three with the most slow-moving stock value has no ad spend in the last 7 days from any campaign, a known positive margin, and at least 80% of its units costed. Money is the cost tied up (cash, not a loss), Partial when costs are incomplete. A test budget, not a forecast. |

**One decision per campaign.** The rules on a campaign are chosen in order: run out before restock; else scale blocked; else stock unknown. They never fire together, and all of them outrank the ad rules' SCALE in the decision precedence (CUT beats SCALE, HOLD beats SCALE), so a campaign never carries SCALE and a stock decision at once. The restock itself stays on the variant (`inventory_stockout_before_restock`, `inventory_reorder_now`), so the card that asks to order and the card that holds the campaign tell one story. `inventory_ads_on_low_stock` is kept: it is a HOLD on the product, so where it overlaps `stock_ads_wrong_product_pushed` the larger conservative amount wins.

**Unknown stays Unknown.** An unconfirmed lead time keeps the amount and marks it Partial with `LEAD_TIME_NOT_CONFIRMED`. Unlinked ads give `UNMAPPED_SPEND` and a Partial amount when they are 20% or more of the campaign's spend; a campaign with no linked product raises nothing (`ads_link_products_to_unlock` covers it). A platform whose tracking is untrusted is not a raise candidate.

Thresholds are in `STOCK_ADS_CONFIG` (`src/modules/stock-ads/stock-ads.ts`).

## Creative decisions (AHM-259, AHM-263)

Platform numbers only: no frame analysis and no AI. Each creative has one read (`GET /v1/stores/:storeId/creatives/reads`, money viewers only; code in `src/modules/creatives/creative-read-model.ts`) built from four whole store-local weeks ending yesterday: spend and share of its platform's creative spend, click rate, CPM, frequency, age, hook rate (Meta 3-second plays ÷ impressions, TikTok 2-second views ÷ impressions), hold rate (ThruPlays or 6-second views ÷ hook views), the checkpoints curve, and a weekly series. The 3-second plays are stored as `videoMetrics.sec3` from Meta's `video_view` action. The video length comes from a best-effort Graph read (`GET /?ids=…&fields=length`, 50 videos per call) saved on the creative payload and projected as `providerData.videoLengthSeconds`; a failed read never fails the sync. With the length known the curve is in seconds and the biggest drop says between which seconds; without it the curve stays shares of the video and the seconds are `null`. Meta's 15-second plays are not requested: no documented insights field was confirmed.

**Evidence.** HIGH, MEDIUM or LOW with the reasons in `evidence.limits`. LOW (under 1,000 impressions, or under 100 plays for a video, or no video metrics) gets no finding. MEDIUM: length unknown, age unknown or under 7 days, or a missing hook count. Every video finding carries the limit "Based on checkpoints the platform reports, not a second-by-second view."

**Baseline.** The median of the store's own other creatives with the same product (a single confirmed product), platform, objective and media, each with evidence above LOW, when there are at least three. Otherwise the creative's own earlier weeks (at least two with enough impressions). Otherwise no finding: nothing is compared with an invented benchmark. Weak is below 75% of the baseline; strong is at least 120%.

| Rule | Action | When |
| --- | --- | --- |
| `creative_hook_weak` | FIX_CREATIVE | hook rate weak |
| `creative_body_weak` | FIX_CREATIVE | hook at or above baseline, hold rate weak; names the seconds of the biggest drop when the length is known |
| `creative_cta_weak` | FIX_CREATIVE | hook and hold at or above baseline (or an image), click rate weak |
| `creative_fatigue` | FIX_CREATIVE | frequency up each of three weeks and at least 20% over the first, while click rate (or hook rate) fell at least 20%; every week needs 1,000 impressions. One card: it replaces the three funnel rules for that creative |
| `creative_spend_concentration` | FIX_CREATIVE | one creative at least 14 days old carries 70% or more of its platform's creative spend; never beside another finding on the same creative |
| `creative_winner_scale` | SCALE | hook at least 120% of baseline, hold and click at or above, and at least 10 orders credited by the Metrico pixel in the week (the same minimum as the campaign raise); never when the product would run out before a reorder, and `STOCK_UNKNOWN` is added when its stock is not known |

The funnel rules are one chain: a creative is judged at the first stage that fails, never twice. Money at stake is Unknown on all of them (what a better creative earns cannot be worked out in advance). `creative_fatigue_symptoms` and `video_retention_deterioration` keep their keys and now carry a FIX_CREATIVE decision on the same creative, so the decision precedence shows one card with the others as "also considered". Thresholds are in `CREATIVE_RULES_CONFIG` (`src/modules/creatives/creative-rules.ts`).

## Parcels the courier brings back (AHM-266)

For a store that ships cash on delivery through a courier, an ad is judged on orders that were kept, not on every order placed.

- **Return fee as a cost.** A return leg (return to sender, or a customer return pickup) that has come back, with a courier fee and a currency, becomes one `RETURN_SHIPPING` return-loss cost, source `BOSTA_CHARGE`, recognised on the day the courier says it came back. The event id is `courier-return-fee:<shipment id>`, so the sweep is safe to repeat. A leg with no fee or no currency records nothing: it stays missing. The sweep (`CourierReturnChargeService`) runs with the daily maintenance run.
- **Break-even by product.** The Money statement's return loss is shared over products in proportion to the return loss recorded on each product's own orders (an order's cost is split over its lines by revenue), so a product the courier brings back often keeps a lower margin and a higher break-even ROAS. The total still equals the statement. With no return loss recorded on any product's orders it is spread evenly, as before. The campaign's `breakEven.basis` says the return loss is taken per product.
- **Credited orders.** An order the courier brought back (refused and sent back, or delivered and then returned by the customer) is not counted in `attributed.orders` or `attributed.roas`, and is counted in `attributed.returnedOrders`. `attributed.orderValueRoas`, the platform-comparable number, still counts every credited order so the gap to the platform's ROAS is not distorted. `attributed.stillMovingShare` is the share of counted orders whose parcel is still moving.
- **Limitations on ad decisions.** `COURIER_RETURNS_EXCLUDED` when 10% or more of the credited orders came back. `COURIER_OUTCOME_NOT_FINAL` when 20% or more of the counted orders are still moving; it also lowers confidence by 0.1. Both thresholds are in `ads-decision.config.ts`.
- **Finding `delivery_product_refusal_loss`** (area DELIVERY, courier stores only, hidden from Viewers). A product with at least 10 finished orders, refused at least 15% of the time and at least 1.5 times the store average (store needs 30 finished orders in the last 60 days). It names the product, the rate against the store, and the courier fees paid on those parcels (a minimum when some parcels gave no fee). It has no `decision`: no action in the decision set means "confirm these orders by phone".
- **Not covered.** Revenue and per-product gross margin still count a refused order's sale; only ad crediting leaves it out. The courier does not say why a parcel was refused.

## Funnel chain per campaign (AHM-260)

A campaign that looks like a losing ad is often a landing page or a checkout problem. For each campaign with enough sessions the chain runs in the order a shopper travels: **ad** (clicks per impression) → **landing** (sessions that reach a product page) → **cart** (viewers who add to cart) → **checkout** (carts that start checkout) → **purchase** (checkouts the pixel saw complete). A stage is **broken** when its rate is under 60% of what the store's other campaigns get at the same stage, and only the **first** broken stage is named, because later stages are starved by it.

- **Sessions to campaigns.** A session belongs to the campaign of its first touch that carries a campaign id (`metaCampaignExternalId` or `tiktokCampaignExternalId`). The last 14 complete days are read. `GET /v1/stores/:storeId/tracking/campaign-funnel` returns every campaign's steps (entered, moved, rate, comparison rate, status `OK`, `BROKEN` or `UNKNOWN`), the first broken stage and `linkedShare`, the share of paid sessions that carry a campaign id.
- **Nothing is guessed.** No chain when under half of the paid sessions carry a campaign id, when the campaign has under 200 sessions, when the other campaigns have under 400 together, or when fewer than 30 shoppers reach a stage (that stage is `UNKNOWN`). The ad stage needs clicks from the platform and 1,000 impressions.
- **Decisions.** Landing and cart breaks give `FIX_LANDING`; checkout and purchase breaks give `FIX_CHECKOUT`, rule `funnel_ad_healthy_checkout_broken` when the ad is fine and `funnel_first_broken_stage` otherwise. They target the campaign, so by precedence they outrank a `CUT` on it: the cut stays as a considered alternative and the card says "Cutting the budget would not fix it." when the ad is healthy. A broken ad stage is shown in the chain read but raises no second decision: the creative rules own the ad.
- **Money** is the extra orders a week the campaign would bring if only that stage matched the others, times what one order leaves after costs. Unknown when costs or the downstream rates are not known; the low end is half the estimate.
- The existing store-level rules (`storefront_checkout_dropoff_spike`, `storefront_source_sessions_no_purchases`) already carry `FIX_CHECKOUT` and `FIX_LANDING` decisions.

## Customers and campaigns (AHM-261)

Customer behaviour is a second line beside first-order break-even. It never changes the headline ROAS, a threshold or whether an ad rule fires.

- **Retention by campaign.** A customer belongs to the paid campaign Metrico's own attribution credited their verified first order to. `GET /v1/stores/:storeId/customers/campaigns` (needs the money capability) returns, for the store and for each campaign, repeat rate and contribution per customer at 30, 60 and 90 days, over customers old enough to have lived through each horizon. Aggregates only: no customer key, order id or per-person row.
- **`ltvAdjusted`** (on each campaign's decision input): horizon, customers, repeat rate against the store's, first-order and repeat contribution per customer, cost of winning a customer (spend ÷ customers first credited in the last 7 days, needs 5) and the payback in days (`WITHIN_HORIZON`, `BEYOND_HORIZON` or `UNKNOWN`). States `NOT_CAPTURED` (customer sync off) and `TOO_SMALL` (under 30 matured customers for the campaign) show nothing. The store baseline needs 100 matured customers.
- **On decisions.** A CUT or SCALE gains a `CUSTOMERS` reason, for example "First-order break-even stays the headline. Beside it: 60% of its customers ordered again within 60 days (31% more than the store average), paying back its cost per customer in about 62 days."
- **`customers_campaign_low_retention`** (area ADS): a campaign whose customers reorder under 60% as often as the store's and at least 5 points less. A `HOLD` with target type `CAMPAIGN_CUSTOMERS` (so it never replaces a CUT on the campaign): do not raise its budget on first-order results alone. Money is the repeat contribution its last 30 days of customers lack against an average customer.
- **`customers_first_product_retention`** (area CUSTOMERS): a first product whose customers reorder at least 1.5 times as often as everyone else (30 customers in the group, 100 in the baseline). A `SCALE` on the product, so a `RESTOCK` on the same product outranks it. Money Unknown.
- **Not done:** an amount on `customers_repeat_rate_dropping`. It has no matching decision action, and inventing one would mislead.

