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
- `PUT /v1/stores/:storeId/integrations/payment-gateways/paymob/api-key` body `{ "apiKey": "..." }`, null takes it out. The key is checked with Paymob first. 422 `PAYMOB_KEY_INVALID`, 503 `PAYMOB_UNAVAILABLE`, 409 `NOT_CONNECTED`.
- `POST /v1/integrations/payment-gateways/webhooks/:token` (public; the gateway calls it)

## Provider facts used

- **Kashier**: `x-kashier-signature` = HMAC-SHA256 over the `data.signatureKeys` fields (sorted, values URL-encoded, `key=value` joined by `&`), keyed with the Payment API Key. A test in the suite reproduces the digest published in Kashier's guide. Branch on `data.status` (`SUCCESS`, `FAILURE`, `PENDING`), never on `event`. `authorize` is not a payment until a `capture` succeeds. The fee is in the webhook (`settlementInfo`: `totalSellingFees`, `vat`, `settledAmount`). Its documentation has no example of this block and no payout date.
- **Paymob**: `hmac` query parameter = HMAC-SHA512 over 20 fixed fields of `obj`, concatenated in order (`PAYMOB_HMAC_FIELDS`). The callback carries no fee. `amount_cents` is read as cents. The fee is read with the merchant's own API key: `POST /api/auth/tokens`, then `GET /api/acceptance/transactions/{id}` (`accept_fees_cents_int`, `vat_cents_int`, `settlement_amount_cents_int`, `is_settled`, `value_date`). What these fields mean is not documented, so they pass the check below.

## Fee, VAT and payout

Saved apart for each payment: `feeAmount` (everything taken, VAT included), `feeVatAmount`, `settledAmount` (what is paid out) and `settledAt`.

- Neither company says whether its fee has the VAT inside. The figures are used only when they agree to the cent: the payment less the payout is the fee plus the VAT, or the fee alone (then the VAT is inside it). Otherwise all of them stay Unknown.
- No word about VAT: `feeVatAmount` is null, never 0.
- Paymob is read by the hourly worker (`gatewayFees`), at most 200 payments a store and run: once for every paid payment, then once a day for 45 days until it is paid out. A figure about another amount, currency or payment is refused. A key Paymob refuses is not tried again until a new one is saved (`REJECTED`).
- An answer of Paymob may hold customer details. Only the money fields are read; nothing else is stored or logged.
- `GET` has `fees` per gateway: `apiKey` (`NOT_NEEDED`, `MISSING`, `SAVED`, `REJECTED`) and how many `payments` there are `withFee`, `withVat` and `paidOut`.

Used in: profit (docs/PAYMENT_FEES.md; without the VAT when the business gets VAT back, docs/VAT.md), Money flow, and the VAT page.

## Unknown stays Unknown

A fee the gateway does not report is `null`, never 0. Kashier's `amount` is read as major units; that is an assumption to confirm against a real event.

## Not done yet

- No history: only payments whose webhook arrived are known.
- Kashier's payout dates. Its settlement reports are live only and their fields are not documented.
- The order match is exact on the order reference; how each merchant passes the Shopify order number to the gateway is not verified.
- One real answer of each company is needed to confirm the fee fields.
