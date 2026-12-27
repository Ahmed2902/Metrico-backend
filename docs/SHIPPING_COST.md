# Shipping cost source of truth (AHM-180, 04.2)

Each store picks **one** source for shipping cost, effective-dated. Orders keep the source that applied on the day they
were created: a switch never rewrites history.

| Source | Cost of an order | Profit/loss |
| --- | --- | --- |
| `SHOPIFY_SHIPPING_CHARGE` | what the customer paid for shipping | always 0 |
| `MERCHANT_RULE` | the region's rate, else the default rate (a flat rate is just a default with no regions) | charged minus cost |
| `COURIER` | the courier's delivery fee on the order's linked shipments (AHM-211) | charged minus cost |

## Rules

- **Default.** A store with no saved setting uses `SHOPIFY_SHIPPING_CHARGE` and reports `needsSetup: true` /
  `confirmed: false`, so the app can ask the merchant to confirm. The label says "default, not confirmed".
- **Effective dates.** `PUT /shipping/setting` adds a row from `effectiveFrom` (default now) and closes the previous row at
  that moment. A start at or before the current row's start is refused (`SHIPPING_VERSION_ORDER`). An order before the
  first row uses the default.
- **Courier.** `COURIER` is selectable only with an active courier connection (`SHIPPING_COURIER_NOT_CONNECTED`, 422,
  otherwise) and is then recommended. The cost of an order is the sum of `shippingFeeAmount` over its live delivery
  shipments (`FORWARD`, `EXCHANGE`; replaced and cancelled shipments, cash collections and return legs are left out), labelled
  "Courier fees (Bosta)". It is **Unknown**, never zero, never a partial sum and never the customer's charge, when the order has no
  linked shipment (`NO_LINKED_SHIPMENT`), a leg has no fee yet (`COURIER_FEE_MISSING`), the fee has no recorded currency
  (`CURRENCY_UNKNOWN`: Bosta does not say it in the webhook, so it is not assumed) or is in another currency
  (`CURRENCY_MISMATCH`). Orders switch source by their creation time, so choosing `COURIER` only affects orders from the switch date. Orders placed since the courier was connected use it without a choice (docs/COURIER_PROFIT.md).
  `GET /summary` returns `unknownByReason` and Data quality items (`COURIER_SHIPMENT_NOT_LINKED`, `COURIER_FEE_MISSING`,
  `COURIER_FEE_CURRENCY_UNKNOWN`).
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

- The fees Bosta reports are saved on each shipment (docs/BOSTA_CONNECTION.md) but are not checked on a real account yet (AHM-204). An order whose fee is not reported is Unknown with `COURIER_FEE_MISSING` or `NO_LINKED_SHIPMENT`.
- Return shipping fees in the return-loss costs (`RETURN_SHIPPING`, AHM-183): `resolveCourierReturnFee` prices the return legs and is ready for that consumer.
- Wiring shipping profit/loss into the Money in & out read model: AHM-184.
