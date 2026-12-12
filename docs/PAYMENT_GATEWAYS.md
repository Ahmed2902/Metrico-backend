# Payment gateways (AHM-269)

A generic layer for payment gateways, the way couriers and ad channels are generic. Paymob and Kashier are the first two. Both were built **from their published documentation and have not been run against a live or sandbox account**. The API reports this as `verification: UNVERIFIED`.

## What it does

1. The merchant saves the gateway's signing secret (Paymob: HMAC secret; Kashier: Payment API Key). It is stored encrypted and never returned.
2. Metrico returns a webhook URL with a random token. The merchant pastes it into the gateway dashboard.
3. Each event is verified with the saved secret **before** anything is parsed or stored. A bad signature is a 401 and stores nothing.
4. The verified transaction is saved once per gateway transaction id (`PaymentGatewayTransaction`), and linked to a Shopify order only on an **exact** match of the merchant order reference to the order name (with or without `#`) or the Shopify order id. No match is `UNMATCHED`, more than one is `AMBIGUOUS`. Nothing is guessed.

Routes (open to every store, like the other integrations; `manageConnections` role to change):

- `GET /v1/stores/:storeId/integrations/payment-gateways`
- `POST /v1/stores/:storeId/integrations/payment-gateways/:provider/connect` body `{ "secret": "..." }`
- `POST /v1/stores/:storeId/integrations/payment-gateways/:provider/disconnect`
- `POST /v1/integrations/payment-gateways/webhooks/:token` (public; the gateway calls it)

## Provider facts used

- **Kashier**: `x-kashier-signature` = HMAC-SHA256 over the `data.signatureKeys` fields (sorted, values URL-encoded, `key=value` joined by `&`), keyed with the Payment API Key. A test in the suite reproduces the digest published in Kashier's guide. Branch on `data.status` (`SUCCESS`, `FAILURE`, `PENDING`), never on `event`. `authorize` is not a payment until a `capture` succeeds. A fee is reported only when `amount - settledAmount` equals `totalSellingFees + vat` (or `totalSellingFees` alone when no VAT is sent), to the cent, because the documentation does not say whether the fees include VAT. Otherwise it is Unknown.
- **Paymob**: `hmac` query parameter = HMAC-SHA512 over 20 fixed fields of `obj`, concatenated in order (`PAYMOB_HMAC_FIELDS`). The callback carries no fee. `amount_cents` is read as cents.

## Unknown stays Unknown

A fee the gateway does not report is `null`, never 0. Kashier's `amount` is read as major units; that is an assumption to confirm against a real event.

## Not done yet

- The cost resolver still uses actual fees for Shopify Payments only. The stored gateway fee is not yet fed into profit. That changes a locked money rule, so it needs a decision first.
- No Paymob or Kashier API calls (no transaction lookup, no backfill). Only webhooks.
- The order match is exact on the order reference; how each merchant passes the Shopify order number to the gateway is not verified.
