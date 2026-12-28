# Campaign intelligence demo data

Use the **Live Data / Demo Data** control above the workspace. If there are no campaigns, the same control is offered as **Explore demo data**. Sync at least one Shopify product and variant first. No TikTok account, credentials, campaigns, or advertising payment method are needed.

The demo includes five TikTok campaigns, five ad groups, ten ads, and 60 days of deterministic daily delivery and conversions. It also simulates Shopify sales, product costs, inventory, and storefront funnel aggregates so existing product economics and recommendation rules have complete inputs. Use a reporting period of up to 30 days for complete comparison history. Provider-specific unsupported capabilities (such as normalized TikTok creative retention) remain honestly unavailable.

Product and variant identities come from the currently authorized store's synchronized Shopify catalog (up to four products and one variant each). Thus the Metrico test store uses its actual Shopify IDs; production stores never read another tenant's catalog. Product names, handles, variant prices and SKUs are copied; ad identities, sales, costs and inventory are simulated. Revenue shown in demo mode is simulated commerce evidence, not real Shopify revenue.

## The decision story (AHM-256)

The demo is built so each part of the Advisor shows a real decision, produced by the same rules a live store runs. When the demo database is seeded, the finding sources run once over it (`src/demo-dataset-steps.ts`), so the feed, "Top recommendations" and a finding's detail all read stored findings, never fixtures. The demo seeds the costs a merchant would have set up (a flat shipping cost, one card fee rule, product costs for three of the four products) so every break-even is Known, except where the story says otherwise.

| Campaign | Product | What it shows | Decision |
|---|---|---|---|
| Prospecting · Best sellers | products 1 and 2 | ROAS about 4.2 against a break-even near 1.8, steady for two weeks, 14 credited orders a week | `SCALE` (raise the budget, capped at 20%) |
| Retargeting · Creative fatigue | products 2 and 1 | ROAS fell to about 0.85 two weeks ago; frequency 4.8 and falling click-through | `CUT` (`ads_below_break_even`) |
| Catalog · Low stock | product 3 (one unit left) | ROAS about 2.0: above break-even, not enough headroom to scale | none from ads; the inventory rules raise `RESTOCK` and `HOLD` for the product because an ad is sending traffic to it |
| Catalog · Costs missing | advertises "Demo · Gift box" (no cost); its buyers buy product 4 | sells well, but the margin of what it advertises cannot be known | `FILL_COSTS` (money Unknown, never a guess) |
| Prospecting · No purchases | products 1 and 2 | spend and no orders in two weeks; its ad is fine (clicked like the others) but only about one visitor in five reaches a product page | `FIX_LANDING` (`funnel_first_broken_stage`). The `CUT` from `ads_spend_without_purchases` stays on record as considered, because the landing page, not the ad, is what to fix (AHM-260) |

Each order the pixel "sold" carries first-party attribution evidence naming its campaign and ad, so credited orders and Metrico's ROAS are real reads, not copies of the platform numbers. One purchase in eight has 35 detailed visits of its own, so the visitor journeys can be explored. Around them `demo.visits.ts` writes the visits of an ordinary store in bulk: one that bought for every other order with attribution evidence, and about 290 a day that bought nothing, from TikTok ads, Google search, a newsletter, a partner site or straight to the store. Links from ads and the newsletter carry a campaign tag. About one visit in forty buys, and more people leave at checkout in the last 30 days than before. The daily counts are added up from the same visits, so both agree. Only visits that bought and those of the last three days keep their single events.

The demo store earns about 12% of its sales in both scenarios. Products 1 and 4 also sell every day without an ad (more of them with a courier, where parcels come back and sales are counted without VAT); two in three of those orders are credited to a Google search or a direct visit and the pixel saw nothing before the rest.

The storefront pages (`/tracking/*`), event delivery, creatives and the Business Brain answer in demo mode too. Sync health, setup status and conversion destinations describe the real account and answer 409 `DEMO_UNSUPPORTED_SURFACE`.

What an ordinary store has around its orders is in `src/modules/demo/demo.everyday.ts`: four customers in five pay for shipping, about a fifth more than a parcel's basic fee; one order in six uses the code WELCOME10 (10%); every order has a region, with a courier the one its parcel went to; and event delivery shows purchases sent to TikTok, where a few were refused, a few buyers did not agree to share, and the newest is on its way. Meta and Google are not set up there. Nothing is ever sent: the destination holds no credential and no sender reads this database.

The funnel chain (AHM-260) reads each campaign's visits. The demo seeds 15 paid visits a day for each of the five campaigns over the last 14 days; four behave like a working funnel and "No purchases" loses most visitors before a product page. The same visits are added to the store's daily behaviour rollup, so the session list and the rollup agree. These visits carry a campaign id but no order link; the funnel's last stage is "the pixel saw checkout complete", not "an order was linked". Every demo order has a customer: a store-scoped key (no names or contacts), assigned in order of purchase so about three orders in four are somebody's first. The Customers page, cohorts and the advisor reads (`/advisor/*`) therefore have data in demo mode.

The stock buying plan has one supplier, Nile Textiles (30% deposit, the rest on arrival), set on products 1 and 3. Product 1 has an order on its way whose balance is due in five days, which raises `purchase_payment_due`; product 3 has a purchase that is only planned (`src/modules/demo/demo.purchases.ts`). Product 2 has neither, because its thin stock is what holds the best-sellers campaign.

The cash forecast has a balance from today and one from last week, payout delays of 7 days (cash on delivery, only with a courier) and 3 days (card), and a lowest level (`src/modules/demo/demo.cash.ts`). The balance stays above the level, so `cash_runs_low` is not raised. No old monthly cost is seeded.

Expenses (`src/modules/demo/demo.expenses.ts`) are on in the demo, whatever the store's own flag says: the pay of two departments on day 28, rent on day 1, software once a year, a loan that is cash only, and an electricity bill three days late, which raises `expense_payment_late`. They are read only: `POST /costs/expenses/preview` is the one call besides the reads that is allowed, because it saves nothing.

Months of the profit and loss: the last finished month is closed for the second time and has a change since; earlier ones are open (docs/MONTH_CLOSING.md).

Who owes what (docs/WHO_OWES_WHAT.md): with a courier, Bosta is marked as having paid up to nine days ago, so some cash is late, some is expected and some is not collected yet; card payments follow their usual three days. Three orders by bank transfer are not paid (2, 6 and 13 days ago); without a courier a fourth, 40 days ago, was paid in part, so that total is Unknown. Also without a courier: one order in ten is cash on delivery whose payout days were never entered, so the page asks for them, and one order four days ago was paid through two companies, so it is unclear. A second supplier, Delta Packaging, delivered ten days ago and its balance is two days late.

### Two scenarios: without and with a courier

`X-Metrico-Demo-Scenario: no-courier` (the default) is a store with Shopify and ads. Shipping cost comes from the merchant's flat rule, and every order paid by card.

`X-Metrico-Demo-Scenario: courier` is the same store with a connected Bosta account and a parcel for every order, simulated like a market where most customers pay on delivery:

- 70% of orders are cash on delivery (the courier charges a collection fee on the parcel); the rest paid by card.
- Each parcel has its own timeline of events (created, in transit, out for delivery, then delivered or delivery failed). Recent orders are still moving, so the "in progress" states exist.
- About one parcel in seven is refused or never reached and comes back as a return-to-sender parcel. Product 2 is refused far more often than the rest, and Assiut costs more and fails more often. A few delivered parcels are later returned by the customer.
- Shipping cost is the courier's reported fee on each parcel (the store's shipping source is `COURIER`), so the Money statement and every break-even read real parcel fees.
- Returned goods are inspected for most refused parcels.

Nothing in the courier scenario states a result. It seeds parcels, events, fees and inspections, and the same rules a live store runs read them. The same ad decisions are asserted in both scenarios (`tests/modules/demo/demo.decisions.test.ts`); that test also found and fixed a real fault: the Money statement did not read courier fees for its shipping cost, so a store on courier fees showed every order's shipping cost as Unknown.

The courier scenario also exercises the returned-parcel rules (AHM-266): every returned parcel's courier fee becomes a return-shipping cost when the dataset is seeded, product 2 carries more return loss than product 1 and so a lower margin, orders the courier brought back are left out of what a campaign is credited with, and `delivery_product_refusal_loss` names product 2. Revenue and gross margin still count a refused order's sale (see `docs/ADVISOR_FEED.md`).

The stock × ads rules (AHM-258) have their own story in both scenarios. The demo catalog is five products. Product 3 has one unit left under a running campaign, so "Catalog · Low stock" gets a CUT (`stock_ads_run_out_before_restock`). Product 2 has 25 units, enough for 14 days at today's pace but not if the best-sellers campaign is raised as the ad rules suggest, so that campaign gets a HOLD with units to order (`stock_ads_scale_blocked`) instead of a SCALE, and Product 2's own card asks for the restock. Product 5 sold on its own (no ads) until about five weeks ago, then stopped, so it holds slow-moving stock with a known margin and no ad spend (`stock_ads_overstock_push`, a SCALE test budget on the product). The product limit for the demo catalog is 5 (`DEMO_PRODUCT_LIMIT`); a store with fewer products gets fewer stories.

The creative rules (AHM-263) have three stories in both scenarios. Every demo ad is a 21-second TikTok video with a hook around 32% and a hold around 42%, so each creative is judged against its own earlier weeks (the demo has fewer than three comparable creatives per product). The Product 2 "Customer review" ad in the best-sellers campaign had a 33% hook until this week and 13% now (`creative_hook_weak`). The Product 1 "Product story" ad in the creative-fatigue campaign has frequency climbing 2.9 → 3.6 → 4.4 over the last three weeks while its click rate falls (`creative_fatigue`). The Product 1 "Product story" ad in the best-sellers campaign was re-cut this week: hook 31% → 43%, click rate 1.8% → 2.6%, 11 orders credited by the pixel, and stock that covers them (`creative_winner_scale`).

Product margins (AHM-267) differ on purpose so the Products screen has something to sort and filter. At full price products 1, 3 and 4 keep a 65% margin (the ad decisions above are written against it), Product 2 leaves 45%, and Product 5 (slow-moving stock, no recent sales) leaves 20% but shows Unknown in a 30-day window because it sold nothing in it. The discount code takes a point or so off each. `tests/modules/demo/demo.decisions.test.ts` pins these numbers and the `MARGIN_LOW` / `MARGIN_HIGH` ordering with Unknown last, in both scenarios. Margin here is product revenue less product cost before ads; fees and return loss are store-level (`docs/PRODUCT_PROFIT.md`).

The demo also adds six products of its own to the catalogue, named "Demo · …" (`demo.products.ts`), so the product advice can be seen: "Demo · Clearance mug" sells for less than it costs (`product_sold_at_loss`), 12 of the 20 orders with "Demo · Desk lamp" also have "Demo · Spare bulbs" (`product_bought_together`), and 8 of 24 units of "Demo · Slim-fit shirt" were refunded (`product_refunds_high`), and "Demo · Travel bottle" sold every day until the last one went (`inventory_sold_out`). No ad shows those five. The sixth, "Demo · Gift box", has no cost: it sold a little about ten weeks ago and one campaign still advertises it. So Home, Money and the profit and loss have a known profit for the last 30 days and the 30 before, and a 90-day range shows what an Unknown profit looks like. Product 5 is the one that stopped selling (`product_stopped_selling`); the ad test it also qualifies for is listed as the other option. The monthly sales target is out of reach without a courier and within reach with one; the warning `money_month_behind_target` needs 7 full days of the month, so it is not there in the first week.

Demo reads of `/findings` (feed, `top`, one finding) and `/ads` are allowed with `X-Metrico-Data-Mode: demo`. Changing a finding's status is rejected like every other write. In the no-courier scenario the store has no courier, so courier-only rules do not run.

Two prices changed 31 days ago in both scenarios. Product 1 went up (from 85% of today's price) and leaves more profit a day since; Product 2 was cut (from 120%) and leaves less, which raises `price_change_worse`. Orders, payments, parcels and ad results before that day use the old price; the number of orders does not depend on it.

Returned orders (`src/modules/demo/demo.returns.ts`): without a courier two orders wait for an answer in "Returns to check"; with a courier the setting "back in stock unless lost" is on and three orders count by it. They are extra orders from three months ago, before the 60 days of the other pages and the 90 days ad advice reads costs over, so profit, margins and ad advice stay as they are; the month they are in has its returns Unknown without a courier.

## Boundaries

- Real authentication, store membership and subscription checks run before selecting a demo database. Demo mode does not alter billing or grant plan access.
- A request-local AsyncLocalStorage scope directs existing Prisma repositories, raw PostgreSQL queries and recommendation logic to a temporary in-memory PGlite database. The schema is generated from the application's Prisma schema during builds; there is no production database migration.
- No orders, campaigns, subscriptions, dispatch budgets, destinations, credentials or deliveries are added to merchant PostgreSQL. Demo connection rows contain a non-credential sentinel; the one conversion destination has no credential. Background workers never enter the request scope.
- Demo reads bypass Redis, cross-request read coalescing and live analytical caches. Browser request identity and resource caches include the mode; switching modes clears caches and remounts data consumers. In-flight responses retain the mode selected when their request began.
- `X-Metrico-Data-Mode: demo` is accepted only on supported authenticated read surfaces. Mutations, event sending, integrations, billing and other operational surfaces reject this header. The UI also hides editing controls and keeps operational pages behind an explicit switch to Live Data.
- Every demo response has `Cache-Control: no-store`, `X-Metrico-Data-Mode: demo`, and a `dataMode` metadata object; the workspace has a persistent Demo label.
- Mode selection is tab-local and store-scoped. Switching back to Live Data is immediate and writes no merchant settings. Switching datasets clears account/entity filters and returns simulated detail identities to list pages.
- A new demo dataset collects its database statistics (`ANALYZE`) after it is seeded and after the last build step: this database has no background job for it, and without them building the dataset and every demo page are much slower.
- The demo runs in the process of the API, on the live server with 1 GB and half a processor. So each query first makes way for other work when 8 ms have passed (`pglite-adapter.ts`), a new database is a copy of an empty one made by `npm run build` (`demo.template.ts`) instead of being created, and datasets are filled one after the other. Filling one takes about a minute there.
- The demo pool holds at most two datasets open per process (one per store and scenario), closes idle data after 15 minutes and evicts idle data when another one is requested. The files of up to four closed ones are kept for two hours after they were filled, and opened again within a second or two. Active requests are protected from eviction; excess concurrent datasets get a retryable `DEMO_BUSY` response. Initialization is lazy and may take several seconds on the first read.

## Covered read surfaces

Overview; Advisor findings and Top recommendations; inventory reads including the forecast (days of cover, lead time, reorder date), which the stock x ads panel uses, the stock buying plan, suppliers and purchases; the cash forecast, its settings and balances; Ads decisions and break-even; Marketing overview/campaigns/groups/ads; TikTok monitor; Product × Ads and product detail; performance/products/acquisition/inventory analytics; collections; commerce findings/briefs; storefront behavior and attribution aggregates; and read-only catalog/order/inventory previews all use their existing backend handlers against the same dataset.

The business brief and findings remain driven by the existing analytics and deterministic rules. Raw browser session/event replay is not manufactured. Empty weekly archives and unsupported provider capabilities remain empty rather than claiming a simulated capability the live application does not offer.

## Validation

`npm test` includes a PGlite integration suite that runs production repositories and HTTP handlers, checks overview/hierarchy/monitor parity for an identical date range, evaluates real recommendation rules, verifies Shopify identity links and the absence of billing records and sending credentials, and checks authorization and mutation rejection.

The frontend `demo-data.spec.ts` covers the toggle, scoped request headers, cache replacement, persistence across navigation, reversal and the missing-catalog state. Deploy the backend before the frontend.

VAT (docs/VAT.md, `src/modules/demo/demo.vat.ts`): prices hold 14% VAT, product 3 holds 5% and product 4 none. Orders older than 45 days have no rate, so they are not split. With a courier, sales are counted without VAT, every bill of this month says its VAT and the difference is known. Without one, a few older orders have no tax read, and the electricity bill and the packaging purchase do not say their VAT. The bills that came late last month say nothing in both. Two invoices were added by hand: ads and customs.
