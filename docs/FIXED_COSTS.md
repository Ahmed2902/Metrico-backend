# Fixed monthly costs and one-off expenses (AHM-182, 04.4)

Costs that are not tied to an order: salaries, rent, apps, agency fees (monthly), and one-off expenses.

## Rules

- **Months and dates are store-local** strings (`YYYY-MM`, `YYYY-MM-DD`). They do not move with the timezone.
- **Allocation.** A monthly cost is spread evenly over the days of its month. The split is done in whole minor units of the
  store currency (cents for EGP, whole units for JPY) and the leftover units go to the first days, so a month's days add up
  to the monthly amount exactly. A one-off lands on its date. A range inside a month shows that month's share for those days.
- **Changes are versions.** `PUT /fixed/:costKey { fromMonth, amount?, currencyCode?, name?, notes? }` ends the current
  version the month before `fromMonth` and adds the next. A change cannot start at or before the current version's start
  month. Earlier months keep the amount they had.
- **Ending** (`POST /fixed/:costKey/end { lastMonth }`) sets the last month charged. Earlier months are untouched, history is kept.
- **Removing a one-off** (`DELETE /one-offs/:id`) voids it: the row stays as history with who and when, and leaves every total.
- **Currency.** Store currency by default. Another currency is converted with the existing FX service at the last day of the
  month (a fixed cost) or the expense date (a one-off), capped at today. The result lists each conversion with its rate and
  quality (`FRESH` or `STALE_CARRIED_FORWARD`). If no rate exists the charge is listed in `unavailable` (`NO_FX_RATE:USD->EGP`)
  and left out of the totals; `complete` is `false`. It is never converted silently and never counted as zero.

- **Expenses** (AHM-324, `docs/EXPENSES.md`) are newer and have their own tables. With the store flag `expenses`, `GET /operating` holds both, with
  `expenses` as the totals per group and department. `POST /fixed/:costKey/payment-day` makes an expense out of a monthly cost.

## API (under `/v1/stores/:storeId/costs`; members read, OWNER/ADMIN write)

`GET/POST /fixed`, `GET /fixed/:costKey/history`, `PUT /fixed/:costKey`, `POST /fixed/:costKey/end`,
`GET/POST /one-offs`, `DELETE /one-offs/:id`, `GET /operating?days=28` (daily fixed, one-off and total, per-item totals,
conversions, unavailable charges).

Categories for these costs are `OPERATIONS`, `MARKETING` or `OTHER` (the cost model's categories without per-order ones).

## Not built here

Wiring these into the Money in & out read model and profit: AHM-184.
