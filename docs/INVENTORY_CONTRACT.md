# Inventory and demand contract (AHM-196)

One inventory truth per variant: what is on hand, where, and what can be sold, across online and physical (POS) locations. This page is the contract the Products screen, the Advisor and the MCP tool read. Demand, velocity and forecasts (AHM-197 to AHM-201) build on the definitions below and must not redefine them.

## Quantities

All quantities are whole units, per variant, summed over the **counted locations**.

| Field | Meaning (Shopify name) |
| --- | --- |
| `onHand` | Physical units (`on_hand`) |
| `available` | Units that can be sold now (`available`). Can be negative: Shopify allows overselling, and Metrico shows it (`oversold: true`) instead of hiding it |
| `committed` | Units promised to open orders (`committed`) |
| `incoming` | Units on their way, for example on a transfer or purchase order (`incoming`) |

Reserved, damaged, quality-control and safety-stock quantities are stored but are not part of this contract's figures.

## Which locations count

Shopify can hold stock at several locations (a warehouse, a shop with a POS, a pop-up). Only some of them can fulfil an online order. Each location has an effective answer, with its source, in `locations[]`:

1. **Inactive or deleted**: never counts (`INACTIVE`).
2. **The merchant's choice**: `PATCH /v1/stores/:storeId/inventory/locations/:id` with `{ "countsTowardStock": true | false }` (owner or admin). `null` goes back to following Shopify (`MERCHANT`).
3. **Shopify** says whether the location fulfils online orders (`SHOPIFY`).
4. **The only active location** counts when Shopify says nothing (`ONLY_LOCATION`).
5. Otherwise it is **not counted and flagged** (`UNDECIDED`, `needsReview: true`). Metrico does not guess which of several locations is the online one.

Stock at locations that do not count is never added in. It is returned separately as `stock.excluded`, so a merchant can see where the rest of their stock is.

## Unknown, not zero

| `stock.state` | When | `stock.counted` |
| --- | --- | --- |
| `KNOWN` | Tracked, with a stock level at one or more counted locations | the sums (a real `0` stays `0`) |
| `UNTRACKED` | Shopify does not track inventory for the variant | `null` |
| `NO_COUNTED_LOCATION` | Tracked, but no stock level at any counted location (it is only at uncounted ones, or nothing has synced) | `null` |

`stock.reason` says why a state is not `KNOWN`. A screen shows Unknown with that reason, never `0`.

## History

Snapshots are written when stock changes, and once a day when it does not. `GET .../inventory/:variantId?days=30` returns `history.days[]`: the stock at the **end of each store-local day**, carried forward from the last observation at or before that moment, summed over counted locations. A day before the first observation is `null` (Unknown), and `locationsObserved` says how many counted locations had been observed by then. This is the series demand and forecasting use; days with `available <= 0` are the stock-out days.

## Endpoints

| Route | MCP | Returns |
| --- | --- | --- |
| `GET /v1/stores/:storeId/inventory` | `metrico_get_inventory` | Variants with `stock`, `byLocation`, `summary` (counts by state, totals over known stock, oversold count, locations needing review), `locations[]`. Query: `page`, `limit` (max 100), `search` (product, variant, SKU), `state`, `sort` (`title`, `available_asc`, `available_desc`, `onHand_desc`; Unknown stock sorts last) |
| `GET .../inventory/:variantId` | `metrico_get_inventory` + `variantId` | One variant with `history` (`days` 1-365, default 30) |
| `GET .../inventory/locations` | `view=locations` | Locations and whether each counts, with the reason |
| `PATCH .../inventory/locations/:id` | not exposed (read-only tool) | Sets the merchant's choice |

## Demand and velocity (AHM-197)

- **Demand** is units ordered, counted at order time, excluding cancelled orders and test orders, by store-local day and variant. With a courier connected, refused COD units still count as demand and are reported as a separate figure.
- **Velocity** is units per day over 7, 28 and 90 days, **excluding stock-out days** (from the history above) so a stock-out does not look like low demand.
- **Seasonality** is context from Business Brain calendar entries, attached to a forecast. There is no automatic seasonal model.

Storage: `Location.countsTowardStock` (nullable merchant override). No other schema change.

### Reads

| Route | MCP | Returns |
| --- | --- | --- |
| `GET /v1/stores/:storeId/inventory/demand` | `metrico_get_inventory` `view=demand` | Variants ranked by units ordered. Query: `page`, `limit`, `search`, `sort` (`units28_desc` default, `units90_desc`, `title`), `includeNoDemand` (variants with no orders in 90 days are left out unless `true`) |
| `GET .../inventory/demand/:variantId` | `view=demand` + `variantId` | The same item plus `daily[]`: units, refunded, refused, the stock status and available units for each of the 90 days |

Each item has `demand` and `velocity` for the `7`, `28` and `90` day windows. The windows end **yesterday** (the last complete store-local day).

- `demand[w]`: `units` (ordered, cancelled and test orders left out), `refundedUnits` (refund lines on those orders, not subtracted), `refusedUnits` (units on orders whose forward shipment was returned, failed or is returning; `null` with no courier connected, and `courier.mode` says which mode applies). Refused units still count as demand.
- `velocity[w]`: `unitsPerDay` over the days the variant could be bought. A day is **out of stock** when the available units at the end of that store-local day were at or below zero; those days are left out of both the units and the day count, so a stock-out does not look like low demand. `state` is `KNOWN`; `PARTIAL` (stock was not yet observed on some days, which are counted as in stock, and `reason` says how many); `STOCK_UNKNOWN` (untracked, or no day's stock known, so stock-outs could not be left out); or `NO_DAYS_IN_STOCK` (`unitsPerDay: null`). A real rate of `0` stays `0`.
- `seasonality`: the merchant's own Business Brain calendar entries that overlap the 90 days or start within 60 days, each `PAST`, `ACTIVE` or `UPCOMING`. Context only; there is no automatic seasonal model.

## Lead time, safety buffer and supplier (AHM-198)

One setting set, three levels. **A variant setting beats its product setting, which beats the store default**, and each field (`leadTimeDays`, `safetyBufferDays`, `supplierName`) is resolved on its own, so a variant can set only its lead time and still follow its product's supplier.

- **Store defaults** are the existing inventory planning settings on the store (`PATCH /v1/stores/:storeId/intelligence/settings/inventory-planning`, Owner/Admin), extended with `safetyBufferDays` (0 to 365, default 7), `supplierName` (optional, null clears) and `slowMovingDays` (1 to 730, default 90, used by the valuation). A save that leaves out the new fields keeps them. Reading `GET .../intelligence/settings/inventory-planning` and `stride_get_decision_settings` return `inventorySafetyBufferDays` and `inventoryDefaultSupplier` next to the lead time and low-stock threshold. There is no second store for defaults.
- **Overrides** are per product or per variant: `InventoryPlanningOverride`, one row per target, each field nullable (null follows the next level up). A row with nothing left is deleted.
- **History** (`InventoryPlanningHistory`) keeps who changed what and the values before and after, for the store defaults and for every override, and survives the product or variant being deleted.
- **Not the merchant's yet.** The store default lead time (14 days) and buffer (7 days) are Metrico starting values until the merchant saves the planning settings once. Every resolved field carries `merchantConfirmed`, and the Brain context says so in `inventoryPlanning.note`. Do not present starting values as supplier terms.

| Route | MCP | Notes |
| --- | --- | --- |
| `GET /v1/stores/:storeId/inventory/planning` | `metrico_get_inventory` `view=planning` | Store defaults and every override |
| `GET .../inventory/planning/variants/:variantId` | `view=planning` + `variantId` | What applies to one variant: each field's `value`, `source` (`VARIANT`, `PRODUCT`, `STORE`, or `NONE` for a missing supplier) and `merchantConfirmed`, plus `coverDays` (lead time plus buffer) |
| `PUT .../inventory/planning/overrides` | | Owner/Admin. Body: `productId` **or** `variantId`, and any of `leadTimeDays`, `safetyBufferDays` (0 to 365, whole days), `supplierName` (1 to 120 characters). A field left out is unchanged, `null` follows the next level up. Returns the override (`null` and `cleared: true` when nothing is left) and `changed` |
| `DELETE .../inventory/planning/overrides/:id` | | Owner/Admin |
| `GET .../inventory/planning/history` | | `limit` (1 to 100), `page`, newest first |

**Brain.** `metrico_get_brain_context` and `stride://brain/context` carry an `inventoryPlanning` linked section (default lead time, buffer and supplier, `merchantConfirmed`, up to 30 overrides with product and variant names, and a `more` hint when cut), and the `plan_restock` prompt embeds it. Supplier lead times are inventory settings, not Brain sections, so the REST Brain endpoints are unchanged; the web app reads them from `GET .../inventory/planning`.

**For the forecast (AHM-199).** `PlanningService.resolveMany(storeId, [{ variantId, productId }])` returns the resolved values for many variants in one read. The reorder point is velocity times `coverDays`.

The legacy low-stock and runway rules (`inventoryRunwayRiskRule`, `inventorySpendConflictRule`) used only the store default lead time. Since AHM-201 they no longer become Findings: the findings below use the per-variant lead times (see "Inventory findings").

## Stock-out and reorder forecast (AHM-199)

For each variant: days of cover, expected stock-out date, reorder point and suggested reorder date, with confidence. It is built on the same facts as demand and velocity (AHM-197) and the lead time and safety buffer that apply to the variant (AHM-198).

| Route | MCP |
| --- | --- |
| `GET /v1/stores/:storeId/inventory/forecast` | `metrico_get_inventory` `view=forecast` |
| `GET .../inventory/forecast/:variantId` (adds the stored daily trend) | `view=forecast` + `variantId` |

List query: `page`, `limit` (1 to 100), `search`, `status` (`ALL` default, `REORDER_NOW`, `REORDER_SOON`, `OK`, `OUT_OF_STOCK`, `NOT_ENOUGH_HISTORY`, `NO_DEMAND`, `NO_FORECAST`), `sort` (`urgency` default, `days_of_cover_asc`, `units28_desc`, `title`), `includeNoDemand`. The forecast covers the 1000 best-selling variants and says when it was cut (`truncated`).

### Formulas

With `v` = units per day over the last 28 complete store-local days the variant could be bought (out-of-stock days left out, see Demand and velocity), `available` and `incoming` summed over the counted locations, and `L`, `B` the resolved lead time and safety buffer:

| Number | Formula |
| --- | --- |
| `daysOfCover` | `available / v`, one decimal. 0 when out of stock |
| `stockOutDate` | today + floor(`available / v`): the first store-local day expected with no stock left |
| `reorderPoint` | ceil(`v * (L + B)`) |
| `position` | `available + max(incoming, ordered)`, where `ordered` is the units on purchases marked ORDERED in Metrico (0 when there are none, so the number is then `available + incoming`) |
| `daysUntilReorder` | 0 if `position <= reorderPoint`, else `(position - reorderPoint) / v` |
| `reorderDate` | today when `position <= reorderPoint`, else today + floor(`daysUntilReorder`) |
| `status` | `REORDER_NOW` if `position <= reorderPoint`; `REORDER_SOON` if `daysUntilReorder <= 7`; else `OK` |
| `stockOutBeforeRestock` | floor(`available / v`) < `L`: stock runs out before a reorder placed today could arrive |

**Incoming stock.** Incoming units are the ones Shopify reports. Shopify does not say when they arrive, so `stockOutDate` counts only what is available now; the units are added to `position` for the reorder decision, and `daysOfCoverWithIncoming` / `stockOutDateWithIncoming` show the optimistic case, only when units are coming.

**Units on purchases.** A variant on a PLANNED or ORDERED purchase carries `onOrder: { ordered, planned, expectedArrivalDate }`; the key is absent otherwise and nothing else changes. One delivery is often in both places, so the larger of `incoming` and `ordered` counts, not the sum. Known limit: when they are two different deliveries, the smaller one is not seen. A plan is not an order: `planned` never changes `position`, the status or a date.

### When there is no forecast

A number that cannot be worked out is `null` with a reason, never 0.

| `state` | When | Numbers |
| --- | --- | --- |
| `FORECAST` | Stock known, at least 14 days the variant could be bought, sales above zero | all |
| `OUT_OF_STOCK` | Available is 0 or below (oversold) | `daysOfCover` 0, `stockOutDate` today; reorder numbers only with a usable rate |
| `NO_DEMAND` | No sales in the 28 days | `unitsPerDay` 0, no stock-out date and no reorder point (not infinite cover) |
| `NOT_ENOUGH_HISTORY` | Fewer than 14 days the variant could be bought in the window | none; `reason` starts with "Not enough history" |
| `NO_FORECAST` | Untracked inventory, or no counted location holds stock | none; `reason` says which |

### Confidence

`confidence.level` is `HIGH`, `MEDIUM` or `LOW` with `reasons`. It is not a probability. It starts HIGH with a full 28-day history and MEDIUM with 14 to 27 days, then:

- sales variation (coefficient of variation of the weekly rates over the four weeks in the window, weeks with fewer than three in-stock days left out): above 0.75 is LOW, above 0.35 is at most MEDIUM, and with fewer than three usable weeks it is at most MEDIUM;
- fewer than 5 units sold in the window is LOW, fewer than 15 is at most MEDIUM;
- a `PARTIAL` or `STOCK_UNKNOWN` velocity (stock history incomplete) lowers it one level;
- a lead time or safety buffer that is only Metrico's starting value (`merchantConfirmed` false) is at most MEDIUM.

### Stored daily

`InventoryForecastSnapshot` holds one row per variant per store-local day (state, status, available, incoming, units per day, days of cover, reorder point, dates, the lead time and buffer used, confidence), rewritten if the same day is captured again, kept 400 days. It is captured by the daily findings run (03:00 store-local, and after a sync) through a hook registered in the worker; a capture failure is logged and never fails the findings run. The detail read returns the last 90 days, newest first; a day without a row was not captured. Reads never write. Findings that use these numbers are raised by the same source (see "Inventory findings", AHM-201).

Seasonality from the merchant's own calendar is attached for context. There is no automatic seasonal model, so a forecast does not anticipate a calendar event.

## Inventory valuation and cost coverage (AHM-200)

How much money is held in stock, using the same cost as profit.

| Route | MCP |
| --- | --- |
| `GET /v1/stores/:storeId/inventory/valuation` | `metrico_get_inventory` `view=valuation` |

Query: `groupBy` (`variant` default, `product`, `collection`), `page`, `limit` (1 to 100), `search`, `sort` (`value_desc` default, `units_desc`, `title`), `slowMovingDays` (1 to 730; defaults to the store setting, 90), `onlySlowMoving`, `variantId`. Totals and coverage always cover the whole store; the query only chooses the rows. The valuation covers the 2000 best-selling variants and says when it was cut (`truncated`).

**Value.** `available units x unit cost`. The unit cost comes from the cost model's resolver (`CostService.unitCostsAt`, the same code path as order COGS, AHM-179): a variant override beats a product override, either beats the Shopify cost, then **custom COGS items charged per unit** are added. Custom items charged per order or as a share of revenue are not part of what a unit in stock cost and are left out. Oversold variants (available below zero) hold no units.

**Never 0.** A unit whose cost is missing, in another currency than the store, or whose per-unit custom cost cannot be priced is not valued. A variant with such a cost has `value.amount: null` (`UNKNOWN`, with the `reason`); a total or group that mixes known and unknown costs is `PARTIAL`: the amount is the known part and `coverage` says what it covers. Stock that is untracked, or only at locations that do not count, has no count and is not valued (`variantsStockUnknown`). An empty shelf is a real 0.

**Coverage.** `unitCoverage` is the units with a known cost over the units in stock (`null` with no units, never 100%), with `unitsKnownCost` and `unitsUnknownCost`.

**Slow-moving.** Stock is slow-moving when its days of cover (from the forecast, AHM-199) are more than `slowMovingDays`, or when it had no sales in the last 28 days. `slowMoving.value` and `units` count slow stock with a known cost, `variants` counts slow variants whatever their cost. Stock without enough sales history to say (fewer than 14 days it could be bought) is **not** counted as slow: it is reported apart as `unclassifiedUnits` and `unclassifiedValue`. `shareOfValue` is the slow value over the total known value.

**Groups.** A product in several collections is counted in each, so collection values do not add up to the total.

## Inventory findings (AHM-201)

One source for inventory numbers: the findings, the Inventory screens and the MCP tools all read the forecast (AHM-199), valuation (AHM-200) and planning (AHM-198) services. A single findings-run source (`inventoryFindingSource`, registered in `src/workers.ts`) reads the forecast once, stores the day's trend row from that same read, and raises these Findings (area Products). A failed read throws, so the last good findings stay in place.

| Rule | Subject | Fires when | Severity |
|---|---|---|---|
| `inventory_sold_out` | variant | an active product's variant has no stock left and was selling (the pace of the days it could be bought, same evidence gates). The amount is the days until an order placed today arrives × the pace × what a unit leaves; Unknown when enough is already coming (its arrival is not known) or when Shopify keeps selling it without stock | Critical |
| `inventory_stockout_before_restock` | variant | days of cover is shorter than the lead time (a reorder placed today arrives after stock runs out) | Critical at 3 days of cover or less, else High |
| `inventory_reorder_now` | variant | available plus incoming is at or below the reorder point, and the variant does not run out before a reorder could arrive (that one is raised instead). Also raised up to 3 days before the order date (`REORDER_SOON`), so a short safety buffer is not left to the last day | High with HIGH confidence, else Medium; Medium when it is said ahead |
| `inventory_ads_on_low_stock` | product | ads mapped to the product spent in the last 7 days (known, above 0, mapping confidence 0.7 or merchant-confirmed, at least one exact ad) and at-risk variants hold at least half of the product's units sold in 28 days | Critical if any variant runs out before restock, else High |
| `inventory_slow_moving_value` | store | slow-moving stock is at least 25% of the stock value, over at least 3 variants, with at least 80% of units costed | High at 50% or more, else Medium |

**Units to order.** The same number as the buying plan at its usual 30 days of cover: lead time, safety buffer and 30 days after it, less what is available, coming or planned. When stock already coming is enough, the finding asks to confirm that it arrives in time and names no units. A season of the merchant's calendar that starts inside that period is named (`SEASON_AHEAD`); it does not change the number.

**Evidence gates.** The per-variant rules need a real forecast (tracked stock, at least 14 days it could be bought, sales above 0), at least 10 units sold in the 28-day window, and a forecast confidence of MEDIUM or HIGH. Below any of these nothing is raised, and an untracked, no-pace or no-demand variant never fires. A lead time that is only Metrico's starting value caps confidence at MEDIUM and the finding says so (`LEAD_TIME_NOT_CONFIRMED`). Incoming units are noted (`INCOMING_ARRIVAL_UNKNOWN`) because Shopify gives no arrival date. The slow-moving rule never fires on an unknown or mostly uncosted value, and a partly costed value is labelled PARTIAL.

**Retired snapshot rules.** `inventory_runway_risk`, `inventory_spend_conflict`, `unified_inventory_paid_spend_conflict` and `unified_inventory_overstock_weak_demand` are still computed for the recommendations feed but are dropped from Findings (`RETIRED_SNAPSHOT_FINDING_RULES`): they used the store-wide default lead time and an approximate pace. `shared_exposure_inventory_conflict` stays: spend shared across several products has no per-product replacement.

**Commerce MCP.** `metrico_get_inventory` now returns the forecast list (`metrico_get_inventory` view=forecast) instead of its own variant runway calculation. The commerce snapshot's internal variant analysis is unchanged for its own findings and is not an inventory number the screens read.

**`plan_restock` prompt.** It embeds the open inventory findings, the variants at the reorder point (forecast, most urgent first), the products holding slow-moving stock (valuation), and the merchant's lead time, buffer and supplier. The forecast reads are optional: if they fail the prompt says where to look instead.

## Stock buying plan and purchases

What to order, from whom, by when and for how much, and what is owed to suppliers. Request and answer shapes are in `CASH_PLAN_CONTRACT.md`, section A. Reads need `viewMoney`, writes `editCosts`. Everything here is a Metrico record: nothing is written to Shopify, and marking a purchase received does not change Shopify stock.

| Route | MCP |
| --- | --- |
| `GET /v1/stores/:storeId/inventory/buying-plan` | `metrico_get_buying_plan` |
| `GET /inventory/suppliers`, `PUT /inventory/suppliers/terms` | none |
| `GET`, `POST /inventory/purchases`; `GET`, `PUT /inventory/purchases/:id`; `PUT .../payments`; `POST .../status`; `POST .../payments/:paymentId/paid` | none |

| Number | Formula |
| --- | --- |
| stock already coming | `max(incoming, ordered + planned)` |
| `suggestedUnits` | max(0, ceil(`v * (daysUntilOrder + L + B + coverDays)`) - `available` - stock already coming) (`src/lib/suggested-units.ts`). `daysUntilOrder` is the whole days from today to `orderBy`, 0 for an order today: the units belong to that date. An `OK` variant is listed only when its order date falls within the cover days |
| `orderBy`, `arrivesBy` | the forecast's `reorderDate`, and that date + `L` |
| `unitCost` | the purchase price from the cost model (`baseCost`: Metrico override, else Shopify). The merchant's own per-unit extras such as packaging are left out, because the supplier is not paid for them. Another currency is Unknown |

- The plan lists a variant when there is something to order, its status is not `OK`, or an ORDERED purchase of it is past its expected arrival. A variant with no forecast is in `notPlanned` with the reason. It covers the 1000 best sellers and says when it was cut.
- For a later order the units count the stock that will still sell until `orderBy`, so an order placed that day lasts the buffer and the cover days after it arrives. The plan is recalculated on every read.
- An ORDERED purchase that has arrived but is not marked received is counted twice (on the shelf and as coming). The `reason` says so once its expected arrival date has passed. `reason` names no date: the screen shows the dates beside it.
- The inventory findings still give the smaller minimum (lead time plus buffer), so their number is lower than the plan's. `inventory_stockout_before_restock` names units already ordered as a limitation (`UNITS_ALREADY_ORDERED`) without taking them off.

**Payments from terms.** The deposit is due on the order date and the balance on the order date, on arrival, or some days after it (received date, else expected date). The payment stores its own rule, so while it is unpaid it follows the purchase's dates and total, whatever happens to the supplier's terms. Balance = total less everything paid, everything fixed by hand and the unpaid deposit, never below 0. A typed, edited or paid payment never moves. While the total is unknown the amounts stay as last known. Terms are read only when a purchase is created.

When the total rises and nothing unpaid can take the rise (the balance was already paid), one more unpaid BALANCE is added on the due rule of the terms, or on the order date when there was only a deposit. It shrinks with the total and goes away at 0. What the merchant removed or lowered by hand stays out: it is stored on the purchase (`paymentsLeftOut`, with the due rule in `balanceDueRule` and `balanceDueDays`) when they edit the payments, and every later total is worked out from it. The same total therefore always gives the same payments, whatever it was in between. Nothing is added when every payment was typed or edited by hand. Half a cent is rounded up.

**No payments.** An explicit `payments: []` means there is nothing to pay (`StockPurchase.paymentsDeclined`, not in the API answer). A purchase with no payments and without that mark, open or received, is one whose cost or terms were not known: what is owed is Unknown, so `dueNext30Days` is null with the number of such purchases in `dueNext30DaysReason` (`lacksPaymentPlan`). `PUT .../purchases/:id/payments` enters them, also on a received purchase.

**Limits.** At most 500 planned and ordered purchases per store (409 `PURCHASE_LIMIT_REACHED`; a repeated `clientRequestId` still answers 200), a purchase total of at most 1e12, dates from 2000-01-01 to 2100-12-31.

**Supplier.** Names are matched trimmed, single-spaced and in lower case. Which supplier a variant has comes from planning (AHM-198).

**Finding `purchase_payment_due`** (area Money): an unpaid payment on an ORDERED or RECEIVED purchase that is late or due within 7 days; High when late or within 2 days, else Medium. One per purchase, at most 5; the last one says how many more there are. Late and upcoming money are named apart. The amount is cash to pay, not a loss.

**Rollout and recovery.** Migration `20270101300000_stock_purchases` only adds four tables and three enums, with row-level security and no browser grants. It must be deployed before the code, because every forecast read looks up open purchases. If the code has to be rolled back, the tables can stay: older code does not read them, with one exception: a `shop/redact` handled by the old code fails for a store that already has purchases or supplier terms, because their foreign keys restrict deleting the store and its variants. After a rollback, hold such requests and handle them once the new code is back, or delete those rows for that store first. There is no down migration; dropping the tables would lose the merchant's purchases.

## Product picture

Every inventory, demand and forecast item carries `product.imageUrl`: the product's main picture from Shopify, or `null` when the product has none. It is read from the stored Shopify product, so no extra call is made.
