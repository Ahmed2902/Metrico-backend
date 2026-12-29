# VAT (AHM-330)

VAT customers paid, VAT the business paid on what it bought, and the difference, per store-local month. Store flag `vat-report`: on for
every store. Everything is read from records Metrico has; no provider is called. It is a help for the person who files the return, not a
tax return: the difference is never called "VAT you owe".

## VAT collected

Shopify's own tax of each order as it is now (`Order.currentTotalTaxAmount`, shipping included), summed over the orders placed in the month, or with a courier over the orders that count as sales in it (docs/COURIER_PROFIT.md):
not tests, not cancelled, in the store currency. These are the orders and the amount of the profit and loss line "All VAT customers paid",
and it does not depend on the switch `sales-without-tax`. So:

- A refund lowers the month the order was placed in, also when it is made later.
- An order counts until it is cancelled or refunded in Shopify, also when its parcel came back.
- An order whose tax is not read makes `amount` null, with `knownAmount` ("at least") and `unreadOrders`. Never 0.
- Orders in another currency are left out and counted in `otherCurrencyOrders`.

**Per rate** (`byRate`): `rates` (name and percent as Shopify gives them), `shipping`, `withoutVat` and `notSplit`. Sales are without the VAT.
The VAT of all rows adds up to `knownAmount`. An order is split only when its lines and shipping add up to Shopify's tax of the order; a
cent of rounding goes to its largest part. Any other order is in `notSplit` with its whole VAT, never spread by a guess. That is so for
orders read before 27 December 2026: Metrico did not store the rate then, and does not read old orders again for it. Two taxes on one line
have the same sales in both rows, and a refund comes off both in proportion. `byRate` is null above 20,000 orders in a month.

## VAT paid

| From | VAT | Month |
| --- | --- | --- |
| Expenses | `vatPercent` of the expense: inside its amount (114 at 14% has 14), or on top of it with `vatOnTop` (100 at 14% has 14) | The day the bill is due, up to today. Skipped ones and cash-only ones are not in it |
| Stock purchases | `vatAmount`, typed from the invoice, in the currency of the purchase | The day it was received |
| Fees of Bosta | What the merchant said about them (docs/BOSTA_CONNECTION.md) | The day the parcel ended |
| Fees of Paymob and Kashier | As they report it (docs/PAYMENT_GATEWAYS.md) | The day of the payment |
| Bills of Meta, TikTok and Google | The rate the merchant said, on top of the spend the platform reports | The days of the spend |
| Other invoices | `VatInvoice`, entered by hand: customs, software | The date on the invoice |

- `vatPercent` and `vatAmount` null mean "not said", 0 means "no VAT". One item that is not said makes `amount` null, with `knownAmount`
  ("at least") and `notSaid`. Without any record at all it is null too (`NOTHING_RECORDED`).
- `fees` has one row per company and month. `bills` is its parcels or payments, `unknownBills` those whose fee or VAT is not known; `amount` and
  `vat` are those of the rest. `NOT_SAID`: a fee is known and its VAT is not. `FEE_NOT_KNOWN`: the company has not reported a fee.
- `ads` has one row per platform with spend in the month. Its rate is said once per platform (`adBills`, `PUT /business-performance/vat/ad-bills`); no rate is `NOT_SAID`, 0 is
  "no VAT", and spend that is not fully known is `FEE_NOT_KNOWN`. The platforms report spend without VAT, and their bill adds it by the country and by whether the business gave its
  tax number ([TikTok in Egypt](https://ads.tiktok.com/help/article/egypt-vat), [Google Ads](https://support.google.com/google-ads/answer/2375370)), so Metrico asks and never guesses a rate.
- An invoice with `covers` (`BOSTA`, `PAYMOB`, `KASHIER`, `META`, `TIKTOK`, `GOOGLE_ADS`) takes the place of that company's fees or ad bill of the month, so the VAT is never counted twice.
  Left out, it follows from the name of the invoice. Null: it is about something else.
- `missing`: `NOT_SAID`, `FEE_NOT_KNOWN`, `NO_EXCHANGE_RATE`, `NOTHING_RECORDED`.
- The monthly and one-off costs from before expenses have no field for VAT (`canSay: false`). Give a monthly cost a payment day, or enter a
  one-off cost again as an expense.
- `usuallyNoVat` is a hint on salaries. The merchant still says it.
- `notIncluded` names the bills Metrico never sees; the courier, payment companies and ad platforms only where none was ever connected. Their VAT is only here when added as an invoice.
- An expense's `vatPercent` and `vatOnTop` hold for all its payments, earlier ones too.

**What counts in profit.** `getsVatBack` (`PUT /business-performance/vat/gets-vat-back`, `{ getsVatBack }`) is said once: does the business get
back the VAT it pays? VAT it gets back is not a cost, VAT it does not get back is one.

| `getsVatBack` | Expense or product cost with VAT inside | Expense or product cost with VAT on top | Fee of the courier or a payment company | Ad bill |
| --- | --- | --- | --- | --- |
| yes | without its VAT | as entered, it has none in it | without its VAT | the spend |
| no | as entered, its VAT is in it | with its VAT added | with its VAT | the spend, and its VAT as its own line |
| null | as entered | as entered | as the company reported it | the spend |

**VAT on ads is its own line** (`adVat` in Money, "VAT on ad bills" in the profit and loss), there only for a business that does not get VAT back and said a rate above 0. Ad spend,
ROAS and MER stay on what the platforms report. The profit an ad must earn does count it: break-even ROAS is higher by the rate and the break-even cost per order lower, in
Money, on the Ads and Products pages, in "What if" and in the recommendations. The product rows of Product × Ads and the cost per new customer stay on the reported spend. The cash forecast has the VAT in ad payments whatever the answer.

(Expenses: decided by Ahmed on 28 December 2026.) An expense whose VAT is not said counts as entered, whatever the answer. The answer holds for
earlier months too; a closed month keeps its figures and says that they changed. Only profit follows it. Payments are what leaves the bank, so
VAT on top is in them whatever the answer (`toPay` of a payment: 100 at 14% on top is 114): the sums paid and still to pay, late bills, Who owes
what and the cash forecast. `planned` and `paid` stay the amounts as typed, without VAT on top, and so is `amount` when a payment is marked paid. The costs from before expenses
count as they were entered.

**VAT in product costs** is said once for the store (`productCostVat`, `PUT /business-performance/vat/product-costs`): the rate, and whether it is inside the unit costs or comes on
top of them. It holds for Shopify's costs, the merchant's own and those set as a share of the price, on every order, returned and damaged items and the value of the stock. Null: not said,
and they count as entered. After a change Metrico works out all orders again in the background. The list of costs keeps showing the figure as it was entered (`unitCost`), with what it counts
as beside it (`costInProfit`). The buying plan and the cash forecast use what the supplier is paid, VAT included, whatever the answer. VAT paid still comes from the invoice of each stock purchase, never from
this rate. A stock order that arrived sets the unit cost without the VAT of its invoice when the business gets it back (docs/COST_MODEL.md). Custom costs per item (packaging, labels) count as entered.

What the courier keeps from a payout (Money flow, Who owes what) always has the VAT. A return fee is
written as a cost once, by the answer of that day.

`difference` is collected less paid, and null when one of the two is. Below 0: more was paid than collected.

A closed month (docs/MONTH_CLOSING.md) shows the VAT of now. `closing.collected` is what its profit and loss said when it was closed (null when
VAT was not taken out of sales then), and `closing.changed` whether that differs.

## API

Under `/v1/stores/:storeId`. Reading needs `viewMoney`, writing `editCosts`. 404 `VAT_REPORT_NOT_ENABLED` when off.

- `GET /business-performance/vat?month=2026-03`: one month, the current one when left out. 400 `VAT_BAD_MONTH`.
- `GET /business-performance/vat/months?from=2026-01&to=2026-03`: at most twelve months (six when left out) with their `total`.
- `POST /business-performance/vat/invoices` with `{ clientRequestId?, date, name, vatAmount, covers? }` in the store currency: 201, or 200 for a repeated
  request. 400 `VAT_INVOICE_IN_FUTURE`. `DELETE /business-performance/vat/invoices/:id`: the row stays as history and counts nowhere.
- `PUT /business-performance/vat/ad-bills` with `{ provider: META | TIKTOK | GOOGLE_ADS, vatPercent }`, 0 to 100, or null for "not said".
- `PUT /business-performance/vat/product-costs` with `{ vatPercent, vatOnTop }`, 0 for no VAT, null for "not said".
- `vatPercent` (0 to 100, or null) and `vatOnTop` (false when left out of a new one) on `POST /costs/expenses`, its preview, `PATCH /costs/expenses/:id` and in every answer.
- `vatAmount` on `POST` and `PUT /inventory/purchases`, in every answer, and `PUT /inventory/purchases/:id/vat` with `{ vatAmount }`, also for a
  received purchase. 400 `PURCHASE_VAT_TOO_HIGH` above the total.

MCP: `metrico_get_vat`, without the names of single expenses.

## Rollout and recovery

Migration `20270110000000_vat_page` adds two nullable columns and one table (`VatInvoice`), `20270111000000_expense_vat_on_top` one column,
`20270112000000_bosta_fees` the columns for the fees and `Store.getsVatBack`,
`20270113000000_gateway_fees` those of the payment companies and `VatInvoice.covers`, `20270117000000_ad_bill_vat` the table `AdBillVat` (it also sets `covers` of the ads invoices entered before), `20270118000000_unit_cost_vat` two columns on `Store`. To go back, switch the flag off or deploy the
version before; nothing else reads them.
