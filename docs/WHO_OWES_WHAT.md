# Who owes what (AHM-330)

What others still owe the business today, and what the business still owes. Store flag `who-owes-what`: on for every store. Everything
here is read from records Metrico has; no provider is called, and nothing is changed in Shopify, at a courier or at a payment company.

Metrico does not see the bank. No connected source says when a payout arrived, so this page never says that money was received. It says
what is still owed on one of two bases, and names the basis.

## Owed to the business

**Payouts**: one line for the courier (`cod`) and one per payment company (its gateway key; `online` when nothing names the company).

| Basis | What counts as owed |
| --- | --- |
| `PAID_UP_TO` | The merchant said "paid up to this day": everything collected after that day |
| `PAYOUT_DAYS` | The merchant's usual payout days (`cash-settings`): everything whose payout day is today or later. Older money is taken as paid |
| null | Neither is entered: the amount is Unknown (`PAYOUT_DAYS_NOT_SET`), never 0 |

- The day of cash on delivery is the delivery day, as the courier says it. The day of a card payment is the order day.
- `late` is what is past its usual payout day. It needs both a "paid up to" day and payout days: without the first, older money is taken
  as paid; without the second, nobody knows what late is. Then it is null.
- How an order was paid and what it brings in follow the cash forecast (docs/CASH_FORECAST.md): from the order's gateways, a parcel with
  cash on delivery or a matched gateway payment, never from Shopify's payment status. A refund is taken off a card payout.
- With a courier only delivered parcels are owed. `notCollectedYet` is cash on parcels still on the way and on orders of the last 60 days
  without a parcel; it is in no total. A parcel that came back undelivered, or is on its way back, owes nothing.
- Without a courier, cash orders are assumed delivered on their own day (`assumed: true`).
- `fees` is what the courier (delivery and collection fee) or the company takes for these orders, VAT included, `amountAfterFees` what should arrive.
  Null when one fee is not known. The fee for returned parcels is not in it.
- A bank transfer, InstaPay, a gift card or a manual payment goes straight to the merchant: no company owes it. An order paid by a gift
  card and a company has an unknown amount at that company.
- `reason` when the amount is null: `PAYOUT_DAYS_NOT_SET`, `ORDER_AMOUNT_UNKNOWN`, `PAID_UP_TO_TOO_OLD` (over 180 days ago; the last 180
  days are the known part), `TOO_MANY_ORDERS` (over 30,000).

**Customers**: orders not paid (`UNPAID`), paid in part (`PAID_IN_PART`, amount Unknown: the paid part is not read from Shopify) or only
authorised (`AUTHORISED`), however old. Never cash on delivery, never an order whose parcel came back, and an order that does not say how
it is to be paid only when it is a company order (B2B).

**`unclearOrders`**: recent orders that do not say how, or through which of several companies, they were paid. One makes the total Unknown.

## Owed by the business

- **Suppliers**: unpaid payments of purchases that are ordered or received, per supplier, with the late ones. A purchase whose payments
  were never entered makes that supplier Unknown. Planned purchases are only counted (`plannedPurchases`).
- **Expenses**: payments marked by hand that are past their day. An expense nobody marks is taken as paid on its day.

`totals` has both sides and the difference. A side with an Unknown part is null, with `knownAmount`: "at least". `notIncluded` names what is
in no total: tax, ad platform bills, refunds not made yet, and the courier's fee for returned parcels.

## API

Under `/v1/stores/:storeId/business-performance`. Reading needs `viewMoney`, writing `editCosts`. 404 `WHO_OWES_WHAT_NOT_ENABLED` when off.

- `GET /who-owes-what`: the answer above.
- `GET /who-owes-what/orders?party=cod&page=1&limit=50`: the orders behind a party key or `customers`; late ones first, those not collected
  yet last. `{ orderId, name, orderDate, date, amount, state, expectedOn }`, state `LATE`, `EXPECTED`, `OWED` (no payout days), `NOT_COLLECTED_YET`,
  `UNPAID`, `PAID_IN_PART` or `AUTHORISED`. 404 `OWED_PARTY_NOT_FOUND`.
- `PUT /who-owes-what/paid-up-to` with `{ party, paidUpTo: 'YYYY-MM-DD' | null }`: answers the whole page. Null goes back to the payout days.
  400 `PAID_UP_TO_IN_FUTURE`, 404 `OWED_PARTY_NOT_FOUND`.
- The payout days are the existing `GET` / `PUT /cash-settings`. A purchase or expense payment is marked paid with the existing calls.

MCP: `metrico_get_who_owes_what`, without the names of single expenses.

## Rollout and recovery

Migration `20270109000000_payout_marks` adds one table (`PayoutMark`) and changes nothing else. To go back, switch the flag off or deploy the
earlier code; the table can stay. It is deleted by `shop/redact`.

## Not there yet

Matching a real payout to its orders (step 5 of AHM-330), the paid part of an order paid in part, and a past date.
