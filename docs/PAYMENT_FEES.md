# Payment fees (AHM-181, 04.3)

Actual numbers where Shopify has them, clearly labelled estimates elsewhere, Unknown otherwise. Never zero by default.

## Resolution per order

1. **Shopify Payments, actual fee present** → source `ACTUAL`: the sum of the fee records Shopify reported for the order,
   exactly as reported. A fee Shopify returned is a negative record and is summed as is (nothing is guessed on refunds).
2. **Any gateway with a merchant rule** → source `ESTIMATED`: `percent` of the charged amount plus the `fixedAmount`, using
   the rule version effective on the order date. The charged amount is the order's current total plus anything refunded
   (gateways charge on the original payment). With several gateways, the split is used only when Shopify gave per-gateway
   amounts, otherwise the line is Unknown (`NO_AMOUNT`). A rule of 0% and 0 needs no amount: it is a known 0. A rule with only a
   fixed fee stays Unknown there, because one of the gateways may be a failed attempt.
3. **Shopify Payments with no actual fee yet** (payouts scope not approved, or not synced) → falls back to a
   `shopify_payments` rule if there is one (flagged `fallbackFromActual`), otherwise Unknown.
4. **No rule** → `UNKNOWN` (`NO_RULE`). A rule of 0% and 0 is a real zero the merchant chose (for example cash on delivery).
5. Rule currency differs from the order currency → Unknown (`CURRENCY_MISMATCH`). No conversion.

6. **Cash on delivery (AHM-211).** For an order paid by a COD gateway (`cash_on_delivery_cod`, `cod`, ...), the courier's own COD collection fee on the order's delivery shipments is used when it reported one: source `COURIER` (`basis.courier` names it, for example Bosta), preferred over a merchant estimate because it is the real charge. Without a courier fee (no linked shipment, a fee not reported, an unknown or different currency) the merchant rule applies as before. Totals add `courier`.

7. **Paymob and Kashier.** For a gateway whose Shopify name contains `paymob` or `kashier`, the fee the gateway reported on its paid transactions matched to the order (`PaymentGatewayTransaction`, status `PAID`, match `MATCHED`) is used: source `GATEWAY` (`basis.gatewayTransactions` counts them), preferred over a merchant estimate because it is the real charge. Kashier sends the fee in its webhook. Paymob's is read with the merchant's API key (docs/PAYMENT_GATEWAYS.md). When any paid transaction lacks a fee or is in another currency, the order uses the merchant rule, or is Unknown without one. The VAT in the fee is not counted when the business gets VAT back (docs/VAT.md). Totals add `gateway`. In Money this fee is part of the actual payment fees, so net profit goes down by it, as it does for shipping.

A fee under 6 or 7 is reported for the whole order, so it counts once (once for COD, once per provider) even when several gateway
names match it. That is one line, with the key of the first gateway and all the names (`Kashier Card + Kashier Wallet`).

Totals: `total` is `null` while any order is Unknown; use `knownSubtotal` with the counts.

## Data quality items (in `GET /payment-fees/summary`)

- `GATEWAY_WITHOUT_FEE_RULE` per gateway, with the order count.
- `SHOPIFY_PAYMENTS_FEES_ESTIMATED` when Shopify Payments orders used a rule; the message asks the merchant to approve
  payouts access when `shopifyPaymentsActualAccess` is false (the connection's scopes lack `read_shopify_payments_payouts`).
- `ORDER_GATEWAY_UNKNOWN` for orders with no gateway recorded.

## API (under `/v1/stores/:storeId/costs/payment-fees`)

`GET /rules`, `PUT /rules` (OWNER/ADMIN; `{ gatewayName, percent, fixedAmount?, currencyCode?, effectiveFrom? }`),
`GET /rules/:gatewayKey/history`, `POST /rules/:gatewayKey/end` (OWNER/ADMIN), `GET /gateways` (gateways seen on orders and
whether each has a rule), `GET /summary`, `GET /orders/:orderId`.

## What is and is not built

Implemented and tested (database and unit tests): the three tables (migration `20261213000000_payment_fees`, RLS on),
the rules with effective dates, the resolver, the summary and Data quality items, and idempotent ingestion
(`recordOrderGateways`, `recordActualFees`) that a Shopify sync calls.

**Payment gateways come with the order sync.** Every order query (history export, incremental sync, webhook) asks Shopify for
`paymentGatewayNames`, and `ShopifyOrderRepository` stores them in the order's own transaction (the providers layer may not
import `costs`, so it does not go through `recordOrderGateways`). Shopify gives names, not amounts: with several gateways the
split is Unknown and never guessed. A method named in another script, such as Arabic, keeps its letters in the key, and
`الدفع عند الاستلام`, `الدفع عند استلام الطلب` and `الدفع عند التوصيل` count as cash on delivery. Diacritics and other Unicode forms
of the same name give the same key. If Shopify rejects the field, the query is retried without it (as for every other
optional field it names) and the order imports with its gateway Unknown.

**A fee counts from the same moment as the sale.** An eligible order is Assumed revenue when it is created, whatever its payment
status, so its estimated fee counts from then too: leaving it out until the money is captured would show too much profit. An
order whose revenue does not count (cancelled, or a test order) adds no fee.

**Orders stored before this** have no gateway until they are imported again: by the next full order history import, or when
Shopify next reports a change to the order. Until then they are reported as `ORDER_GATEWAY_UNKNOWN`.
An order for which Shopify itself lists no gateway (an explicit empty list, for example a free order) stays
`ORDER_GATEWAY_UNKNOWN` after a new import: there is nothing to import.

**Not built:** the Shopify Payments balance transactions query that would feed `recordActualFees`. Until it exists a Shopify
Payments fee is estimated from the merchant's rule, or Unknown.

Also needed from a human: adding `read_shopify_payments_payouts` to `SHOPIFY_SCOPES` (and the Partner Dashboard request)
when ready; the readiness script does not require it. Metering through the usage budget applies to that sync once written.
