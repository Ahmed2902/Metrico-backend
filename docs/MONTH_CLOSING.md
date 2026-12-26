# Closing a month (AHM-330)

A month that is over can still change: a late refund, a corrected product cost, an expense entered afterwards. Closing a month keeps
its profit and loss as it was, and shows what would be different now. Nothing in Shopify, in the costs or in the expenses is locked.

Store flag `month-closing`: on for every store since the first release. It changes nothing until someone closes a month.

## Rules

- Only a month that is over can be closed, in the store's time zone. Months can be closed in any order.
- Closing and opening again need `editCosts` (Owner, Admin). Everybody who may see money can read it.
- The figures are written once and never changed. Opening a month again needs a reason, and closing it once more is a new version.
  The history keeps every version. The database allows one closing in force per month.
- An Unknown figure stays Unknown in a closed month. It is never turned into 0. A month with something missing can be closed only with
  `acceptMissing: true`.
- What the merchant looked at is what is closed: the checklist comes with a `fingerprint`, and a close with another one is refused.
- No correction is booked in a later month. To take a change into the figures, open the month again and close it.
- A month closed in a currency the store no longer has is not used as figures. It stays in the history.
- Figures worked out with different rules (for example before VAT was taken off) are shown, without a change between them.

## Where the closed figures are used

| Where | Closed month |
| --- | --- |
| Statement, its report, email, PDF, CSV and AI tool | the closed figures, with `closing` |
| The month before, beside it | the closed figures when the whole month is compared (`previousClosed`) |
| Months beside each other | the closed figures, marked `closed` |
| Every order of a month, detail of a line, Money | as it is now. The answer says that the month is closed |

A report saved before the month was closed keeps what it said on that day.

## API

All under `/v1/stores/:storeId/business-performance/profit-and-loss`.

`GET /closing?month=2026-03` answers `status`:

- `NOT_OVER`: nothing to close yet.
- `OPEN`: `checklist`, `needsAccept`, `fingerprint`, and `netSales` and `netProfit` as they would be closed.
- `CLOSED`: see the statement for the figures and the changes.

`history` has every version, newest first: who closed it and when, net sales, net profit, and when, by whom and why it was opened again.
A name is null when the person has none or is gone.

A checklist item is `{ code, count, fixPath, amount?, date?, needsAccept }`. With `needsAccept` true: every code of the statement's
`missing`, `SHOPIFY_NOT_READ` (Shopify was not read since the month ended; `date` is the last day it was) and `ADS_KNOWN_UP_TO`. Only to
know: the other notes of the statement and `NO_EXPENSES`.

`POST /closing` with `{ month, fingerprint, acceptMissing }` answers 201 with the same shape. Refusals, all 409: `MONTH_NOT_OVER`,
`MONTH_FIGURES_CHANGED` (read the checklist again), `MONTH_HAS_MISSING`, `MONTH_ALREADY_CLOSED`.

`POST /closing/reopen` with `{ month, reason }` (1 to 300 characters). 409 `MONTH_NOT_CLOSED`.

`GET /` has `closing`: null, or `{ version, closedAt, acceptedMissing, rulesChanged, changes }`. A change is
`{ key, label, section, kind, sign, closed, closedState, now, nowState, difference }`; `difference` is `now - closed`, null when one of
them is Unknown. A line that only one side has was 0 on the other. `?figures=now` gives a closed month as it is now, with `closing` null.
`comparison` is `RULES_CHANGED` when the two columns were worked out with different rules; every `change` is then null.

`GET /months` has `closed` per month and `rulesDiffer`. `GET /orders` has `closed`. `GET /detail` has `closed`: null, or the amount of
the line when the month was closed, `{ amount, state }`.

## Demo

The demo store has the last finished month closed as version 2: version 1 was opened again for a late bill, and another bill came after
version 2, so there is a change to look at. Earlier months are open, with their checklist. The demo is read only: nothing can be closed or
opened there (`src/demo-dataset-steps.ts`).

## Not there yet

Which single orders changed since a month was closed. The list is per line of the statement.
