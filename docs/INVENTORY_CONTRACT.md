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
| `GET /v1/stores/:storeId/inventory` | `stride_get_inventory` | Variants with `stock`, `byLocation`, `summary` (counts by state, totals over known stock, oversold count, locations needing review), `locations[]`. Query: `page`, `limit` (max 100), `search` (product, variant, SKU), `state`, `sort` (`title`, `available_asc`, `available_desc`, `onHand_desc`; Unknown stock sorts last) |
| `GET .../inventory/:variantId` | `stride_get_inventory` + `variantId` | One variant with `history` (`days` 1-365, default 30) |
| `GET .../inventory/locations` | `view=locations` | Locations and whether each counts, with the reason |
| `PATCH .../inventory/locations/:id` | not exposed (read-only tool) | Sets the merchant's choice |

## Demand and velocity (frozen here, built in AHM-197)

- **Demand** is units ordered, counted at order time, excluding cancelled orders and test orders, by store-local day and variant. With a courier connected, refused COD units still count as demand and are reported as a separate figure.
- **Velocity** is units per day over 7, 28 and 90 days, **excluding stock-out days** (from the history above) so a stock-out does not look like low demand.
- **Seasonality** is context from Business Brain calendar entries, attached to a forecast. There is no automatic seasonal model.

Storage: `Location.countsTowardStock` (nullable merchant override). No other schema change.
