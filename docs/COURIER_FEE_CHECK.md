# Courier fee check (AHM-275)

Catches money the courier takes that the merchant did not expect. **Status: built, mocked.** It is built against mocked Bosta fees. Nothing is verified on a live Bosta account until AHM-204 is done, so the amounts are a lead to check, not proof.

## Expected rates (the rate card)

Settings → Shipping holds one card per period: a default delivery fee, return fee and cash-on-delivery (COD) fee, plus optional per-governorate rows. A region's own fee wins, fee by fee; a fee it does not set uses the default. COD is a flat amount or a percentage of the cash collected (`codPercent: 2.5` is 2.5%), not both. A region that sets either replaces the default COD fee, so the two never mix.

A new card closes the one in force (`effectiveUntil`) and starts the next. A parcel is checked against the card in force on the day the courier shipment was created. A card must start after the current one started.

- `GET /v1/stores/:id/costs/shipping/rate-card`: the card in force, the history, and whether a courier is connected.
- `PUT /v1/stores/:id/costs/shipping/rate-card`: owners and admins (`editCosts`). Regions use the region keys of the shipping rule form (`EG-C`).

## The check

`GET /v1/stores/:id/costs/shipping/overcharges?days=30` (or `from` and `to`). Needs `viewMoney`. Nothing is stored: flags are worked out on every read from the stored shipments, so they disappear when the card or the courier's fee changes.

| Flag | When |
| --- | --- |
| `DELIVERY_FEE_ABOVE_RATE` | A delivery or exchange parcel's shipping fee is above the region's rate (often a higher zone tier). |
| `COD_FEE_ABOVE_RATE` | The COD fee is above the flat rate, or above the percentage of the cash collected. Not compared when the cash amount is unknown. |
| `RETURN_FEE_ABOVE_RATE` | A return leg's fee is above the return rate. |
| `DUPLICATE_RETURN_CHARGE` | An order has more than one live return leg with a fee. Every leg after the first is flagged for its whole fee. |

Each flag carries the shipment, the order, the region, expected, charged and the difference. Totals are per currency.

**Tolerance.** A charge is flagged only when it is above the expected fee by more than the larger of 0.50 and 2% of the expected fee. Amounts are compared in hundredths so binary rounding (61.2 − 60) is not an overcharge.

**Never compared, never zero.** No courier connected, no rate card, a parcel created before the card started, a fee the courier did not report, a parcel still on its way, and a currency that is unknown or different from the card. With no rate card there are no flags, duplicates included, and the response says `NO_RATE_CARD`.

## Where it shows

- **Data quality** (Delivery area): `COURIER_FEE_OVERCHARGE` (warning, with the money when there is one currency) and `COURIER_RATE_CARD_MISSING` (info).
- **Advisor**: finding `courier_fee_overcharge`, raised daily when the last 30 days hold at least 3 flagged charges adding up to at least 50 in the store currency. Other currencies raise nothing.
- **MCP**: `metrico_get_courier_overcharges`, read-only, money-gated.
