# Shipping cost source of truth (AHM-180, 04.2)

Each store picks **one** source for shipping cost, effective-dated. Orders keep the source that applied on the day they
were created: a switch never rewrites history.

| Source | Cost of an order | Profit/loss |
| --- | --- | --- |
| `SHOPIFY_SHIPPING_CHARGE` | what the customer paid for shipping | always 0 |
| `MERCHANT_RULE` | the region's rate, else the default rate (a flat rate is just a default with no regions) | charged minus cost |
| `COURIER` | the courier's own fee (not available yet) | Unknown |

## Rules

- **Default.** A store with no saved setting uses `SHOPIFY_SHIPPING_CHARGE` and reports `needsSetup: true` /
  `confirmed: false`, so the app can ask the merchant to confirm. The label says "default, not confirmed".
- **Effective dates.** `PUT /shipping/setting` adds a row from `effectiveFrom` (default now) and closes the previous row at
  that moment. A start at or before the current row's start is refused (`SHIPPING_VERSION_ORDER`). An order before the
  first row uses the default.
- **Courier.** `COURIER` is selectable only with an active courier connection (`SHIPPING_COURIER_NOT_CONNECTED`, 422,
  otherwise) and is then recommended. Courier fees come from project 08; until they exist the cost of such an order is
  **Unknown** (`COURIER_FEES_NOT_AVAILABLE`), never zero and never the customer's charge.
- **Regions.** Rates are keyed by the AHM-192 region key (`EG-C`). An unknown region, or a region without a rate, uses the
  default rate, and the label says so ("default rate (region unknown)" / "no rate set for Alexandria").
- **Free shipping.** Charged 0 with a merchant rule shows a shipping loss equal to the cost.
- **No currency conversion.** A rule in another currency than the order is Unknown (`CURRENCY_MISMATCH`).
- **Missing data is Unknown.** If Shopify gave no shipping amount the charge is unknown (`NO_CHARGE_DATA`); totals count
  those orders separately and `totalCost` is `null` unless every order is known.

## API (under `/v1/stores/:storeId/costs/shipping`)

- `GET /setting`: current source, `confirmed`, `needsSetup`, what is `available`, `recommended`, history. Members read.
- `PUT /setting` (OWNER/ADMIN): `{ source, defaultAmount?, currencyCode?, rates?: [{ regionKey, amount }], effectiveFrom? }`.
- `GET /summary?days=28`: charged, known cost, profit/loss, shipping loss and loss order count, unknown orders.
- `GET /orders/:orderId`: the resolved shipping for one order with its source label.

The charged amount is Shopify's `currentShippingAmount` (what the customer currently pays after any edits).

## Not built here

- Real courier fees (`COURIER` cost): project 08 / AHM-211.
- Wiring shipping profit/loss into the Money in & out read model: AHM-184.
