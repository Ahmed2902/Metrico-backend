# Cash forecast: a real forecasting model

Contract v0.1 for AHM-327, a proposal. Nothing here is built. It changes how sales still to come are expected in `docs/CASH_FORECAST.md`; that document stays true for everything else.

## What is wrong today
New sales are the average of the last 28 days, by weekday, repeated for 13 weeks. A growing, shrinking or seasonal shop gets a wrong line. There is one line and no range. Nobody knows how wrong it was in the past. The ads slider changes ad spend and not sales.

## What stays exactly as it is
Supplier payments, expenses, booked costs, the balance, payout delays, the delivery rate, orders already placed, the weeks (Sunday to Saturday), and every rule for Unknown. The model replaces one thing: how much customers will pay on **new orders** from tomorrow on.

Store flag `cash-forecast-model`, off by default. Off: today's answer, unchanged, without new fields.

# Part 1: model, range and accuracy

## The number that is forecast
`receipts(day)`: what customers pay on orders placed that day, before refunds, cash on delivery and card together, in the store's currency and time zone. The same orders as today: real, not cancelled.

From it follow, with the shares of the last 28 days: the split over cash on delivery and card, and shipping and fees per 100 of receipts. Refunds follow the same way. If a share is Unknown today, it stays Unknown.

## History
- One query adds up receipts per day in the database, so the 30,000 order limit does not touch it. That limit stays for orders that can still be paid out.
- At most the last 156 weeks, only completed days, from the first order on.
- **What was known then.** For a test at a past date, an order cancelled after that date still counts, because it was not cancelled yet. The query therefore groups by order day and cancel day. Later edits of an order cannot be undone this way: we store only its current total. This is a known limit and it is written in the answer's method text.
- **A day without orders** is a real 0, unless it is one of 3 or more days in a row without any order in a shop that had 2 or more orders a day in the 28 days before. By chance that happens less than once in 400 times. It is an import gap, or the shop was closed. Such days are left out of the level and of every test window, and their number is in the answer.
- **An order without a total** makes its day Unknown: left out in the same way. If more than 5% of the last 28 days' orders have no total, new sales are Unknown, as today.
- **Without `read_all_orders`** Shopify gives only 60 days at the first import. The history then starts there and grows. No range before 21 weeks and no season for over a year. The answer says so.

## Three candidates
All are pure functions of the history before a date. No outside service, no random numbers, the same input gives the same answer.

| | Level | Shape over 13 weeks |
| --- | --- | --- |
| (a) Recent average | the last 28 days, as today | flat |
| (b) Trend | recent 7-day totals, smoothed, newer weeks count more | the trend goes on but fades every week, and never changes the level by more than half in total |
| (c) Trend and season | as (b) | (b) times how last year moved from the same point on |

- Weekday pattern for (b) and (c): the last 8 weeks, pulled towards "every day is equal" when the weeks disagree or are few.
- (b) is Holt's method with a damped trend on 7-day totals that end yesterday. Its settings are chosen from 6 fixed combinations, by the smallest error one week ahead, on data before the date only.
- (c) compares the same weekday 52 weeks earlier: a 3-week average around the target week against the 4 weeks before the start. Half of that difference is used, limited to between half and double. It needs 56 weeks before the date.

## Which one is used
Every past Sunday with at least 8 weeks before it is a test date, at most the last 52. At each, all candidates forecast from what was known then, and are compared with what came. Weeks 1 to 4 and weeks 5 to 13 are judged apart, by the total error over all test dates as a share of total receipts.

(b) or (c) takes the place of (a) for a part only when all of these are true:
- its error is at least 10% smaller than that of (a)
- it was closer in at least 60% of the test dates
- there are at least 12 test dates for weeks 1 to 4, or 18 for weeks 5 to 13

Otherwise (a) stays. If both (b) and (c) pass, the smaller error wins.

What this means in weeks of history: (b) can be used from about 24 weeks for the near part and 39 for the far part. (c) needs 56 weeks *before* each test date, so it can win only after about 72 weeks for the near part and 87 for the far part. Below that the season is not used, because we could not know whether it helps.

## The range
80% of the time the real running total of money in should lie inside it.

- At every test date: real receipts up to week *h*, divided by the forecast of the method now in use, for the **running total** of weeks 1 to *h*. Errors of weeks move together, so weekly ends are never added up.
- The low and high end for week *h* are the 10% and 90% points of those ratios, with the usual correction for a small number of tests.
- At least 12 test dates for that *h*, otherwise that week has no range. So 21 weeks of history give a range for week 1, 33 weeks for all 13. The line is then shown without a range, with the reason. It is never invented.
- The expected line is always inside the range, and the low running total never goes down from week to week.
- Money arrives later than it is ordered. For a balance on day *D* the range is that of orders placed up to *D* minus the payout time, for cash on delivery and card each with its own time and **the same end** of the range for both.
- Shipping, fees and refunds move with the receipts, so the low end also has lower costs.
- Test dates overlap, and choosing a method and measuring it use the same dates. Both make a range too narrow. The proof below measures by how much; if it holds less than 75%, the range is widened by one fixed factor for short histories, the same for every store, written here.

**What the range does not cover**, said on the page: a delivery rate or payout delay that changes, a supplier payment that moves, and an event that never happened before.

## Warning and finding
The warning and `cash_runs_low` look at the cautious end when there is a range. The text says which of the two is short:
- "Expected cash falls below 0 in the week of 11 January."
- "Expected cash stays above 0. If sales are at the low end, it falls below 0 in the week of 18 January."

The finding for the second case is one level less urgent. Without a range both use the expected line, as today, and say that there is no margin in it.

## What the answer adds
Only with the flag on:
- per week `low` and `high` (closing balance) and `rangeReason`: null or `NOT_ENOUGH_HISTORY`. Null with an Unknown balance.
- `lowestCautious`, and `warning.basis`: `EXPECTED` or `CAUTIOUS`
- `model`: `{ near, far }` each `RECENT_AVERAGE`, `TREND` or `TREND_AND_SEASON`; `text` in plain words; `historyWeeks`, `daysLeftOut`, `testDates`; `pastError: { weeks4, weeks13 }` in percent of money in, null with too few tests; `historyLimited` when only 60 days could be imported

Example text: "Based on your last 61 weeks. Sales have been rising, so the next weeks are a little above the recent average. In 40 past checks, the total for 4 weeks was off by 11% on average."

## One outlook with Home
Month pace on Home also expects days still to come, with the same `dailyPace`, from the days of this month. If only cash changes, Home can say "flat" and cash "growing". So with the flag on, month pace takes its **shape** from the same model: its own daily average times (model for that day / recent average of the model). Net sales and money in stay two different figures, but they rise and fall together. Flag off: unchanged. Other uses of a pace (stock plan, forecast module) are not touched and are listed in the build report.

# Part 2: ads
A change in ad spend also changes sales, as a range from this store's own past.

- 7-day totals of receipts and of ad spend, compared with the 7 days before, in percent. Unread and Unknown ad days leave their week out. All channels together.
- The answer is one number: how many percent sales moved for each percent of spend, with an 80% range.
- The slider is offered only with all of: 26 weeks of known spend; 6 or more weeks in which spend moved by 20% or more; and a range that lies above 0. Otherwise there is no slider, and the reason is shown.
- The slider goes only as far as the shop's spend has really moved, at most from -50% to +50%. "What if I stop all ads" is not answered: nobody has seen it.
- The low end of sales uses the low end of this number, together with the low end of the forecast. That is careful on purpose.
- The page says: "In your past, weeks with more ad spend had more sales. That is a connection, not proof that ads caused them." Shops often spend more when sales are good anyway, so the real effect is probably smaller.

# Part 3: events, a later pull request
- New table `SalesEvent`: name, kind, first and last day, expected change in percent. Row-level security on, browser roles revoked. Writes need `editCosts`.
- Days of a past event are left out of the level, trend and weekday pattern, and are not a test window for the normal model.
- Ramadan, Eid al-Fitr and Eid al-Adha are matched to the same event last year, not to the date: they move about 11 days a year. Their dates come as a suggestion that the merchant confirms, because they depend on the moon.
- Expected change: what the merchant typed, or a suggestion from the last time, with the days it is based on. One past event proves little, so the range is not made narrower by it, and the page says so.

# Proof before a store is switched on
Made-up shops with a known truth, fixed seeds, in the normal test run: flat, growing, falling, seasonal, a sudden jump 6 weeks ago, few orders, a gap in the import.

| Must hold | |
| --- | --- |
| The 80% range holds the real running total, over all shops of a kind | 72% to 88% of the time |
| Error of the chosen method against today's average, for each kind | at most 5% worse |
| Growing and falling shops, 40 or more weeks | at least 10% better |
| Same input twice | the same answer |

A jump that happens *after* the forecast is made cannot be in any range that comes from the past. It is in the test as a case that is expected to fail, so nobody claims more.

The set in the test run is small and takes less than 5 seconds. A larger run is a script, and its result goes into the pull request. After that, the same check is run on real stores by reading only daily totals, if Ahmed allows that read.

# Build order
1. Part 1 without Home, 2. Home's month pace, 3. Part 2, 4. Part 3. Each its own pull request behind the same flag. No migration before part 3.

# To decide
1. Home's month pace follows the same model (proposed), or stays as it is with a line that says why the two can differ.
2. The finding for "only the cautious end is short" is shown one level lower (proposed), or not at all.
3. "What if I stop all ads" is no longer answered (proposed). Today the slider allows it, but without any effect on sales, which is the wrong answer.
