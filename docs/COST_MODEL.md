# Cost model (AHM-179, 04.1)

One model for every cost, effective-dated, so a report for an earlier date never changes.

## Tables (`prisma/models/costs.prisma`, migration `20261210000000_cost_model`)

- `VariantCost` (existing): the Shopify unit cost, one row per change with `effectiveFrom` / `effectiveUntil`. The catalog
  sync already ends the open row and adds a new one when Shopify's cost changes (`persistVariantCosts`), so a Shopify cost
  change is never an in-place overwrite. Its `effectiveFrom` is the time Metrico saw the change, not the time it was made
  in Shopify.
- `CogsOverride`: a Metrico unit cost for one product or variant. Variant beats product; either beats Shopify.
- `CostItem`: a custom cost (a box, embroidery, a platform fee). `itemKey` is the item, `version` counts its changes.

Row-level security is on for both new tables, like the courier tables. They are removed with the store by the Shopify
`shop/redact` purge.

## Rules

- A cost applies to an order when `effectiveFrom <= order created time < effectiveUntil` (open end if null).
- Changing a cost adds a row and closes the previous one at the new start; the old row keeps its amount. A new version
  must start after the current one started (`COST_VERSION_ORDER`, 409). Past orders resolve exactly as before.
- **Overlap decision.** Items with *different names* are additive (a box and embroidery both apply, line by line). Two items
  with the *same name and scope* may not overlap in time (`COST_ITEM_OVERLAP`, 409), because that would count one cost
  twice. Reusing a name after the first ended is allowed.
- A missing cost is Unknown, never zero. Order COGS is `KNOWN` with a total only when every line has a cost; otherwise
  `INCOMPLETE` with `total: null` and the known part as `knownSubtotal` (REV-15, fixtures FXT-CST-001).
- A cost in another currency than the order is never converted here: it resolves Unknown with `CURRENCY_MISMATCH`.
  Conversion belongs to the FX layer and the Money read model (04.6).
- Items in category COGS add into COGS everywhere and stay visible line by line (`totals.cogsCustom` next to
  `totals.cogsBase`). Items in other categories are returned by category and are consumed by the later Money work.
- Per-order items apply once per order, and a scoped per-order item only when the order has a line in scope.
- Percent-of-revenue uses the line revenue after discounts; without it the item is Unknown (`NO_REVENUE`). With the store's `order-discount-net` switch off, a line without a discounted total falls back to its full price; with it on it does not, and a line that cannot be read is Unknown ([ORDER_DISCOUNTS.md](ORDER_DISCOUNTS.md)).
- Manual or imported rows in `VariantCost` are treated as variant overrides.

## API (`/v1/stores/:storeId/costs`, members read, owners and admins write)

| Method and path | What |
| --- | --- |
| `GET /cogs-overrides?scopeType&scopeId` | all versions, newest first |
| `PUT /cogs-overrides` | set a cost from `effectiveFrom` (default now); closes the previous version |
| `POST /cogs-overrides/:id/end` | end an override; Shopify's cost applies again |
| `GET /items` · `POST /items` | latest version of each item · create |
| `GET /items/:itemKey/history` | every version |
| `PUT /items/:itemKey` | new version from `effectiveFrom` |
| `POST /items/:itemKey/end` | end the item |
| `GET /coverage?from&to&days` | share of units and orders with known COGS |
| `GET /orders/:orderId` | every cost for the order, per line and per order, with source and version used |

Responses never contain customer data.

## Not in this change

Shipping cost (04.2), payment fees (04.3), fixed and one-off expenses (04.4), COGS reversals and return-loss (04.5), the
Money read model (04.6). The resolver already returns the other categories so those can build on it.
