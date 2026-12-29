# Expenses

Contract v1.4 for AHM-324. It extends the existing costs (AHM-182): there is no second cost engine. Built in the backend behind the store flag `expenses`; what the build added to the contract is in "As built" at the end.

A merchant records every payment the business makes, payroll included, once or repeating, for example "5,000 salary for department X every month on day 28". All paths are under `/v1/stores/:storeId/costs`. Reads need `viewMoney`, writes `editCosts`, as for costs today.

## The idea
The unit is one **payment**. It covers one **period**.
- **Profit** counts the payment spread over the days it covers, whether it is paid or not. VAT inside it is left out when the merchant said the
  business gets VAT back, and VAT on top of it is added when they said it does not (docs/VAT.md).
- **The cash forecast** counts the whole payment once, on the day it is paid.
- The two reads are separate in the code, so no payment can enter one figure in both ways.

## Rules
**Existing costs** (`FixedCost`, `OneOffExpense`)
- Their rows are not moved or changed. New expenses have their own tables; the one cost service reads both.
- Every total stays exactly what it is. The old paths keep working until the new screen is live.
- An old monthly cost has no payment day, so it has no payments and stays spread in the forecast. Setting a day (`POST /fixed/:costKey/payment-day`) makes an expense out of it from this month, or from next month when that day has passed. So nothing past becomes late, and earlier months keep their numbers.

**Groups and departments**
- Groups are the merchant's own, each under one category: Operations, Marketing or Other. Starters: Salaries, Rent, Software, Utilities (Operations), Agency (Marketing), Other (Other). The category cannot change once a group is used, because that would rewrite past months.
- Departments are optional and freely named.
- Both can be renamed and archived, never deleted. An archived one keeps its name on its expenses and is not offered for new ones.
- An expense needs a group. A cash-only payment does not.

**Repeats**
- `ONCE`, `WEEKLY`, `BIWEEKLY`, `MONTHLY`, `QUARTERLY`, `YEARLY`, with a start and an optional end. `payDay` 1 to 31 for the last three; day 29 to 31 is the last day of a shorter month.
- A change of the plan (amount, currency, payment day, group, department) applies from the first payment on or after `fromDate`, and to that whole payment. `fromDate` cannot be before the current month.
- Repeat, kind, start and `coversMonth` cannot change: end the expense and add a new one.
- **`coversMonth`** (only `MONTHLY`): `SAME` (default) or `BEFORE`. `BEFORE` is for a salary paid at the start of a month for the month that just ended: the payment of 1 January covers 1 to 31 December. The forecast still counts it on the day it is paid. With `BEFORE`:
  - The first payment is the first payment day on or after `startDate`, and it covers the whole month before it.
  - `fromDate` of a change means the covered month: it applies from the payment that covers the month of `fromDate`, and that month cannot be before the current one. So on 10 January a raise can start with January, which is paid on 1 February, and not with the payment of 1 January.
  - An end cannot drop a payment that covers a month before the current one; the current month may be dropped. An earlier end is refused with 400 `EXPENSE_END_TOO_EARLY` and `earliestEndDate`. On 10 March, with day 1, that is 1 March: the last salary is February's.
- One payment can have another amount or be skipped. That touches no other payment.

**Payments**
- Statuses from the server: `LATE`, `DUE_SOON` (today to 7 days ahead), `UPCOMING`, `PAID`, `SKIPPED`.
- `trackPayments` is a choice per expense, off by default. Off: a payment is taken as paid on its day (`paidAssumed: true`), and the forecast says so. On: the merchant marks each one paid, with its date and the real amount; an unpaid one is `LATE` after its day. Switching it on makes nothing late from before that day.
- There are no part payments. A paid payment is changed only after undoing "paid" (409 `EXPENSE_PAYMENT_PAID`).

**The plan and what was really paid**
Changing the plan never changes an earlier month. What was really paid for one payment replaces the planned amount in the days that payment covers, also in a past month, until "paid" is undone. Stored reports do not change.

January rent of 5,000, due on 28 January, marked paid on 3 February with 5,200:

| Moment | Profit in January | Profit in February | Cash |
| --- | --- | --- | --- |
| Before | 5,000 | its own rent only | 5,000 late, in the current week |
| Marked paid | 5,200 | unchanged | 5,200 left on 3 February |
| "Paid" undone | 5,000 | unchanged | 5,000 late again |

Planned amount, real amount, paid date and covered days are kept apart. When months can be closed later, the difference can go into the open month without changing this data.

**Cash forecast.** Each payment is in exactly one place:

| Payment | Where |
| --- | --- |
| Paid, or taken as paid, on or before the day of the balance | already in the balance |
| Paid after it, up to today | lowers the opening balance |
| Unpaid | in the weeks, on its day, or now when that has passed |
| Skipped | nowhere |

**Cash only** (`CASH_ONLY`): loan repayments and money the owner takes out. They change the forecast and no profit figure anywhere: not the statement, month pace, what-if, guardrails or break-even. Loan interest is an expense; the form says so.

**Another currency.** The original amount is kept, with the amount in store currency or null and a reason. One conversion per payment, for profit and cash alike. Not convertible is unknown, never 0.

**Hints** are keys and never stop a save: `ADS_ALREADY_COUNTED`, `COURIER_ALREADY_COUNTED`, `PAYMENT_FEES_ALREADY_COUNTED`, `STOCK_ALREADY_PLANNED`, `PACKAGING_ALREADY_COUNTED` (docs/STOCK_LOSSES.md), `SAME_NAME_EXISTS`. The first five need a matching word in the name (English or Arabic) and that source in the store.

**Removing** corrects a mistake. It is allowed at any time while no payment is marked paid by hand; else 409 `EXPENSE_PAYMENT_PAID`, and "paid" is undone first. Payments taken as paid do not stop it. The expense then counts nowhere, also not in past months. The row stays as history (removed, when, by whom) and stored reports stay. `GET /expenses/:id/removal` says before it which past months change and by how much, so the screen can offer "End it instead". Removing an expense that came from an old cost brings that old cost back, and it goes on every month: `restoresOldCost` says so, because a merchant who no longer pays it wants "End it" instead. Old one-off costs are removed as today.

**Limits.** Amount above 0 and up to 1,000,000,000. 500 active expenses and 5,000 in all, ended ones included (`EXPENSE_LIMIT`), 50 groups, 100 departments. Lists: up to 100 rows a page.

## Salaries

A salary is typed once and is up to four monthly expenses that belong together (`salaryId`, `salaryPart`), each with its own payment day: `PAY` (to the
employee), `INCOME_TAX`, `EMPLOYEE_INSURANCE` and `COMPANY_INSURANCE`. Profit, cash, months, late payments and VAT read them as any other expense, and
one payment can be changed or skipped as usual. They go in the group Salaries and carry no VAT.

- The merchant types the `gross`; the pay is the gross less tax and the employee's insurance, worked out here. The company's insurance comes on top.
- 0 means there is none: the part is null and `none` names it. Null means not known: it is in no total, `notEntered` names it in the preview, and the part is null
  and not in `none`.
- `fromMonth` and `lastMonth` are the months **worked**. Tax and insurance are paid on day 15 of the month after unless said otherwise (`coversMonth: BEFORE`),
  so each part costs the month that was worked, and the last tax and insurance come after the last pay. The salary is `ENDED` when nothing more is to be paid.
- A change gives all amounts anew from a month on, not before the current one. A part that is new gets its expense; one that falls away ends with the month before.
- All parts are written in one transaction, or none.
- `notes` (up to 500 characters) is kept on the pay. `PATCH /expenses/:id` with `pay.expenseId` changes it.
- `GET /salaries/insurance?wage=` suggests both shares. Metrico has the rates of Egypt for 2026 (11% and 18.75% of a wage from EGP 2,700 to 16,700),
  used for a wage in EGP. `rates.outOfDate` is true in any other year. Other percents can be given; without rates and percents `available` is false.
  Income tax is not suggested: the merchant or the accountant types it.

| Call (under `/costs`) | Body or query | Answer |
|---|---|---|
| `GET /salaries` | `state=ACTIVE\|ENDED` | `{ currency, today, items: Salary[] }` |
| `GET /salaries/insurance` | `wage, currencyCode?, employeePercent?, companyPercent?` | `{ available, insuredWage, employeePercent, companyPercent, employeeInsurance, companyInsurance, rates }` |
| `POST /salaries/preview` (saves nothing) | as below | `{ currency, gross, pay, total, notEntered, parts: Array<{ part, amount } & the preview of its expense> }` |
| `POST /salaries` | `{ name, gross, incomeTax, employeeInsurance, companyInsurance, currencyCode?, departmentId, paidTo, notes?, fromMonth, lastMonth, pay: { payDay, coversMonth }, tax?, insurance?, trackPayments, clientRequestId? }` | 201 `Salary`; repeat 200. 400 `SALARY_NOTHING_LEFT` |
| `GET /salaries/:id` | | `Salary` |
| `POST /salaries/:id/changes` | `{ fromMonth, gross, incomeTax, employeeInsurance, companyInsurance, tax?, insurance? }` | `Salary`, or 409 `SALARY_ENDED`, `EXPENSE_PAYMENT_PAID` |
| `POST /salaries/:id/end` | `{ lastMonth }` | `Salary`, or 400 `EXPENSE_END_TOO_EARLY` |
| `DELETE /salaries/:id` | | `{ id, removed: true }`, or 409 `EXPENSE_PAYMENT_PAID`. For a mistake: past months change too |

Migration `20270114000000_salaries` adds two nullable columns to `Expense`, `20270115000000_salary_none` one list, kept on the pay. The version before reads the parts as four plain expenses.

## Covered periods

1. **First payment:** the first pay day on or after `startDate`. ONCE, WEEKLY and BIWEEKLY: `startDate` itself.
2. **Period:** ONCE = that day. WEEKLY / BIWEEKLY = the payment day and the next 6 / 13 days. MONTHLY = its calendar month. With `coversMonth: BEFORE`, the calendar month before it. QUARTERLY / YEARLY = 3 / 12 calendar months, starting with the month of the first payment. Each of these months carries an equal amount (the first months take the leftover cents), spread over the days of that month. So 12,000 a year is 1,000.00 in every month.
3. **First part-period:** days before `startDate` are cut off, and the full amount (for QUARTERLY and YEARLY: that month's equal share) is spread over the days that are left. Nothing is pro-rated; the merchant can change that one payment. With `BEFORE` nothing is cut off: the first payment covers the whole month before it.
4. **End:** no payment after `endDate`. The last payment still covers its whole period. Cutting it would rewrite earlier months: a yearly cost of 12,000 ended in June would put 2,000 in each month from January to June.
5. Skipped = 0 on every day of its period.

| # | Case | Result |
|---|---|---|
| 1 | 5,000 monthly, day 28, from 1 Jan 2026 | Jan 1×161.30 + 30×161.29; Feb 4×178.58 + 24×178.57; Apr 20×166.67 + 10×166.66. Each = 5,000.00 |
| 2 | Same, Feb 2028 (29 days) | 11×172.42 + 18×172.41 = 5,000.00 |
| 3 | Day 31 | Paid 31 Jan, 28 Feb (29 in 2028), 31 Mar, 30 Apr |
| 4 | 100.00 over 3 days (starts 28 Apr, day 30) | 33.34, 33.33, 33.33 |
| 5 | 100.00 over 31 days | 18×3.23 + 13×3.22 = 100.00 |
| 6 | 5,000, starts 16 Mar, day 28 | 16–31 Mar: 16×312.50. With day 5: first payment 5 Apr, March 0 |
| 7 | Monthly, ends 10 Apr | Day 28: last payment 28 Mar. Day 1: the 1 Apr payment covers all of April |
| 8 | Raise to 6,000 from 16 Apr | Day 28: April is 30×200, March stays 5,000. Day 5: April stays 5,000; May is 26×193.55 + 5×193.54 = 6,000.00 |
| 9 | March skipped | March 0 and no payment; February and April unchanged |
| 10 | 700 weekly from Wed 28 Jan 2026 | 28 Jan–3 Feb at 100: January 400, February 300. Next payment 4 Feb |
| 11 | 1,000 every 2 weeks from 20 Feb 2026 | 12×71.43 + 2×71.42: February 642.87, March 357.13 |
| 12 | 3,000 quarterly from 10 Jan 2026, day 10 | 1,000.00 a month. 10–31 Jan: 10×45.46 + 12×45.45; Feb: 12×35.72 + 16×35.71; Mar: 25×32.26 + 6×32.25. Next 10 Apr covers Apr–Jun |
| 13 | 12,000 yearly from 1 Jan 2026 | 1,000.00 in every month, also in a leap year. 100.00 a year: 4 months of 8.34, then 8 of 8.33 |
| 14 | 12,000 yearly from 29 Feb 2028, day 29 | Covers Feb 2028 to Jan 2029. February's 1,000 is on 29 Feb alone. Next payment 28 Feb 2029 |
| 15 | 250 once on 5 Mar | 250 that day, nothing on any other day |
| 16 | JPY 1,000 over 31 days | 8×33 + 23×32 = 1,000 |
| 17 | 5,000 monthly, day 1, `BEFORE`, from 1 Feb 2026 | The 1 Feb payment is January's cost: 1×161.30 + 30×161.29. The 1 Mar payment is February's: 4×178.58 + 24×178.57 |
| 18 | Same in the forecast | 5,000 on 1 Feb and 5,000 on 1 Mar, whole |
| 19 | `BEFORE`, day 1, from 1 Jan 2026, entered on 10 Jan 2026 | The 1 Jan payment covers December 2025, a month already over: the preview shows it in `pastMonths` |
| 20 | `BEFORE`, day 1, on 10 Jan 2026 a raise to 6,000 from January | December (paid 1 Jan) stays 5,000. January (paid 1 Feb): 26×193.55 + 5×193.54 = 6,000.00 |
| 21 | `BEFORE`, day 1, last month worked is March | End on 1 April or later in April: the 1 Apr payment covers March. An end on 31 March would leave March without a cost |
| 22 | `BEFORE`, day 1, on 10 Mar 2026 the merchant ends it; the last month worked was February | Earliest end: 1 March, the payment for February. March costs nothing. `lastPayment`: 1 Mar 2026, February. With day 28 the earliest end is 28 March, because February is paid then |

## Answers

```ts
type Status = 'LATE'|'DUE_SOON'|'UPCOMING'|'PAID'|'SKIPPED';
type Money = { amount: number; currency: string; storeAmount: number|null; reason: string|null };
type Payment = { expenseId: string; name: string; kind: 'EXPENSE'|'CASH_ONLY'; periodStart: string;  // key of the payment
  date: string; covers: {from:string;to:string}|null;                        // null for CASH_ONLY
  planned: Money; paid: (Money & {date:string})|null;                         // as typed, without VAT on top
  toPay: Money;                                                              // what leaves the bank: with VAT on top. Every sum uses it
  paidAssumed: boolean; changed: boolean; status: Status };
type ExpenseInput = { name: string; kind: 'EXPENSE'|'CASH_ONLY'; amount: number; currencyCode?: string;
  groupId: string|null; departmentId: string|null; paidTo: string|null; notes: string|null;
  repeat: 'ONCE'|'WEEKLY'|'BIWEEKLY'|'MONTHLY'|'QUARTERLY'|'YEARLY';
  payDay: number|null; coversMonth: 'SAME'|'BEFORE'; startDate: string; endDate: string|null; trackPayments: boolean;
  vatPercent?: number|null; vatOnTop?: boolean };                                      // docs/VAT.md; always in an answer, null: not said
// "Last salary: March, paid on 1 April". lastCoveredMonth is null for ONCE, WEEKLY, BIWEEKLY and CASH_ONLY.
type LastPayment = { date: string; lastCoveredMonth: string|null };
type Expense = ExpenseInput & { id: string; currencyCode: string; category: 'OPERATIONS'|'MARKETING'|'OTHER'|null;
  groupName: string|null; departmentName: string|null; state: 'ACTIVE'|'ENDED'|'REMOVED';
  nextPayment: Payment|null; nextChange: {fromDate:string;amount:number}|null; canRemove: boolean;
  lastPayment: LastPayment|null;                                             // null without an end hints: string[] };
```

| Call | Body or query | Answer |
|---|---|---|
| `GET /expenses` | `state, kind, groupId, departmentId, page, limit` | `{ currency, today, items: Expense[], withoutPaymentDay: Array<{costKey,name,category,amount,currency}>, pagination }` |
| `POST /expenses/preview` (saves nothing) | `ExpenseInput` | `{ payments: Payment[] (next 6), lastPayment: LastPayment\|null, pastMonths: {count, amount: number\|null}, hints }` |
| `POST /expenses` | `ExpenseInput & { clientRequestId? }` | 201 `Expense`; repeat 200 |
| `GET /expenses/:id` | | `Expense & { versions }` |
| `PATCH /expenses/:id` | `{ name?, paidTo?, notes?, trackPayments? }` | `Expense` |
| `POST /expenses/:id/changes` | `{ fromDate, amount?, currencyCode?, payDay?, groupId?, departmentId? }` | `Expense` |
| `GET /expenses/:id/end?endDate=` (saves nothing) | | `{ allowed: boolean, earliestEndDate: string, lastPayment: LastPayment\|null }` |
| `POST /expenses/:id/end` | `{ endDate }` | `Expense`, or 400 `EXPENSE_END_TOO_EARLY` |
| `GET /expenses/:id/removal` | | `{ allowed: boolean, reason: 'PAYMENT_MARKED_PAID'\|null, pastMonths: Array<{month: string, amount: number\|null}>, restoresOldCost: { name, amount, currency }\|null }`; `amount` is what leaves the cost of that month |
| `DELETE /expenses/:id` | | `Expense`, or 409 `EXPENSE_PAYMENT_PAID` |
| `GET /expenses/payments` | `from, to, status, expenseId, page, limit` | `{ currency, items: Payment[], pagination }` |
| `PUT /expenses/:id/payments/:periodStart` | `{ amount: number }`, `{ skipped: true }`, or `{ reset: true }` | `Payment` |
| `POST /expenses/:id/payments/:periodStart/paid` | `{ paidDate, amount? }`, or `{ paidDate: null }` to undo | `Payment` |
| `GET /expenses/month?month=YYYY-MM` | | See below |
| `GET`/`POST /expense-groups`, `PATCH /expense-groups/:id` | `{ name, category }`; `{ name?, archived? }` | `{ groups: [{ id, name, starterKey, category, archived, inUse }] }` or one |
| `GET`/`POST /expense-departments`, `PATCH …/:id` | `{ name }`; `{ name?, archived? }` | Same, without category |
| `POST /fixed/:costKey/payment-day` | `{ payDay, groupId, departmentId, trackPayments }` | 201 `Expense` |

```ts
// GET /expenses/month: payments whose planned day is in the month
type Part = { total: number|null; knownTotal: number; paid: number|null; stillToPay: number|null; notConverted: number };
{ month; currency; expenses: Part; cashOnly: Part;
  cost: { total: number|null; knownTotal: number; notConverted: number };    // "Cost of January": see below
  groups: Array<Part & {id:string|null; name:string|null}>; departments: Array<Part & {id:string|null; name:string|null}> }

// Added to GET /business-performance/money on total and comparison.total, flag on only: the cost of the days in the range
expenses: { byGroup: Array<{id:string|null; name:string|null; category:string; amount:number|null; knownAmount:number; notConverted:number}>;
            byDepartment: Array<{id:string|null; name:string|null; amount:number|null; knownAmount:number; notConverted:number}> }
```

- `cost` is the cost of all days of the month: planned days included, also in the current and later months, old monthly and one-off costs included, `CASH_ONLY` excluded.
- `GET /expenses` without `state` gives `ACTIVE` and `ENDED`, never `REMOVED`.
- `GET /expenses/payments?status=LATE` without `from` and `to` gives every late payment, oldest first. Otherwise both are needed, at most 366 days apart; they filter the planned day, both ends included.
- A payment can be marked paid also when the expense is not tracked, to record the real amount.
- `Money.reason` is a code. There is one: `NO_FX_RATE:USD->EGP`, with the two currencies.
- In demo mode the reads answer with the example rows, whatever the store's own flag says.
- **The two totals differ on purpose.** A yearly 12,000 paid in January is 12,000 in the January **payments** and 1,000 in the January **cost**. The screens need two different labels.
- Both Money lists add up exactly to `fixedCosts` + `oneOffExpenses`. Old costs appear with `id: null`.
- A payment due in January and paid in February belongs to January in `/expenses/month`.

**Cash forecast additions**
- `weeks[].expensePayments: Array<{expenseId, name, kind, dueDate, amount, status}>` and `weeks[].out.cashOnly`.
- Assumptions: `expenses_taken_as_paid`, `expenses_paid_on_balance_day`.
- The text "no payment day is stored" shows only when old costs are in the range.

## Tables

Its own migration, additive only. All ids are UUID. All five tables have `storeId` (FK to Store, cascade), RLS on, and `anon`/`authenticated` revoked. Links between them use (`id`, `storeId`), so rows of two stores cannot be joined.

| Table | Columns | Constraints and indexes |
|---|---|---|
| `ExpenseGroup` | `name`, `nameKey`, `category` CostCategory, `starterKey?`, `archivedAt?`, `createdAt`, `updatedAt` | Unique (`storeId`,`nameKey`), (`storeId`,`starterKey`), (`id`,`storeId`). CHECK category is one of the three |
| `ExpenseDepartment` | `name`, `nameKey`, `archivedAt?`, `createdAt`, `updatedAt` | Unique (`storeId`,`nameKey`), (`id`,`storeId`) |
| `Expense` | `clientRequestId?`, `kind`, `repeat`, `coversMonth`, `name`, `paidTo?`, `notes?`, `startDate`, `endDate?`, `trackPaymentsFrom?`, `replacesFixedCostKey?`, `replacesFromMonth?`, `voidedAt?`, `voidedByUserId?`, `createdByUserId?`, `createdAt`, `updatedAt` | Unique (`storeId`,`clientRequestId`), (`storeId`,`replacesFixedCostKey`) among those not removed, (`id`,`storeId`). CHECK `coversMonth` BEFORE only with MONTHLY; end ≥ start; both `replaces*` set or neither. Index (`storeId`,`voidedAt`,`startDate`) |
| `ExpenseVersion` | `expenseId`, `version`, `fromDate`, `fromPeriodStart`, `amount` Decimal(20,6), `currencyCode`, `payDay?`, `groupId?`, `departmentId?`, `createdByUserId?`, `createdAt` | Unique (`expenseId`,`version`), (`expenseId`,`fromPeriodStart`). CHECK amount > 0, `payDay` 1 to 31. Expense: cascade. Group, department: **NO ACTION**. Indexes (`storeId`,`groupId`), (`storeId`,`departmentId`) |
| `ExpensePayment` (only payments with something stored) | `expenseId`, `periodStart`, `plannedAmount?`, `skipped`, `paidDate?`, `paidAmount?`, `updatedByUserId?`, `updatedAt` | Unique (`expenseId`,`periodStart`). CHECK `paidDate` and `paidAmount` both set or neither; skipped excludes paid. Expense: cascade. Index (`storeId`,`paidDate`) |

NO ACTION, not RESTRICT: RESTRICT is checked at once and can block the cascade when a store is deleted. Cover this with a DB test.

## Switch, demo and other places
- Store flag `expenses`, off by default. Off: the new paths answer 404 `EXPENSES_NOT_ENABLED` and every number is today's. Switched off again: nothing is lost, new expenses are not counted, and costs that got a payment day count as before. If the flag cannot be read, the money read fails instead of quietly showing a higher profit.
- Month pace works out new expenses for the whole month exactly. For old costs its formula stays.
- Demo: read-only example rows; only the preview may be called.
- MCP: one read tool with totals per group and department, without names of single expenses. Audit entries name no expense, amount or note. All tables are in the shop purge.
- Finding `expense_payment_late`, and an export.

## How we prove that totals stay the same
Before any change, a test saves today's answers of the cost read, Money, month pace, what-if, guardrails and the forecast for a fixed set of old costs. They must be identical afterwards with the flag off, and with it on without new expenses.

## For the monthly profit and loss report
Category, group, department, covered days, planned and real amount and the conversion are all in the data, and Money gives the totals per group. The report works nothing out itself.

## Decided after v1.0
- A mistake can be removed at any time unless a payment was marked paid by hand.
- Yearly and quarterly costs are equal per month, as an accountant expects in a monthly profit and loss report.
- A salary can cover the month before its payment.
- Skipping or changing one past payment, tracked or not, is a fact about that payment, like the real amount: it corrects the days it covers.

## As built

| File (`src/modules/costs/`) | Does |
| --- | --- |
| `expense-schedule.ts` | Payments, covered days, versions, status, ends. Pure |
| `expense-views.ts` | What a payment means for profit, for cash and for a month. Pure |
| `expense-read.service.ts` | Reads for Money, the forecast and the finding, behind the flag |
| `expense.service.ts`, `expense-groups.service.ts` | What the merchant enters and changes |
| `operating-cost.service.ts` | The one cost read: `operating` for profit, `cashCosts` for the forecast, `expenseMonth` for month pace |

Details the contract left open
- `periodStart` is the first day of the covered period, before the first part-period is cut off. For MONTHLY, QUARTERLY and YEARLY it is always the first of a month.
- A new payment day that falls before `fromDate` leaves that one payment on the day it had, also when that payment was changed before. The same when it would move a payment still ahead to a day already over: that would count as paid.
- Two changes for the same payment: the second takes the place of the first. A change that was already planned for later keeps what it set itself, where an amount and its currency belong together; what it did not touch follows the earlier change. After a new payment day a planned change still starts with the first payment on or after its own date. When that is the payment the new change starts with, what was entered now wins and the planned change gives only what was left out.
- A new payment day that would put a payment after the end answers 409 `EXPENSE_CHANGE_AFTER_END`: move the end first.
- A change that reaches a payment marked paid answers 409 `EXPENSE_PAYMENT_PAID`. A change of currency that reaches a payment with its own amount answers 409 `EXPENSE_PAYMENT_CHANGED`.
- `earliestEndDate` exists for every repeat: the day of the last payment with a covered day before this month, or of a later one marked paid by hand. A later end than the current one is refused (409 `EXPENSE_ENDED`) when it would add a payment with days before this month.
- An expense is `ENDED` when its end has passed. A single payment ends on its own day; its `endDate` in the answers is null.
- `nextPayment` is the first one still to make, a late one included. `amount`, `payDay`, `groupId` and `departmentId` are those of the last change whose `fromDate` has come.
- A tracked single payment entered after its day is late. A tracked repeating expense has nothing late from before it was entered.
- `removal.pastMonths` is the net change: for an expense that came from an old cost, that cost is taken off, and a month that does not change is left out.
- In `/expenses/month` a paid payment counts with its real amount, `groups` and `departments` are of `expenses` only, and a skipped payment counts nowhere.
- `BEFORE` is refused for `CASH_ONLY`, which covers no days.
- With the flag on, an old cost that became an expense can no longer be changed or ended at `/fixed/:costKey` (409 `FIXED_COST_MOVED`).
- In Money a payment that cannot be converted makes every day it covers unknown.
- The one old cost per expense is held by an exclusion constraint, not a partial unique index: the drift check would ask to drop the index.

- `nextChange` leaves out a change after the end. The connected AI is told about the expenses tool only when the flag is on.
- An old cost and its payment day are written under one lock. When two people change it at the same moment, the second gets 409 `FIXED_COST_CHANGED`.

Other codes: `EXPENSE_NOT_FOUND`, `EXPENSE_REMOVED`, `EXPENSE_LIMIT`, `EXPENSE_CHANGE_IN_PAST`, `EXPENSE_NO_PAYMENT_LEFT`, `EXPENSE_NO_PAY_DAY`, `EXPENSE_PAID_ONCE`, `EXPENSE_PAID_IN_FUTURE`, `EXPENSE_PAYMENT_NOT_FOUND`, `EXPENSE_PAYMENT_SKIPPED`, `EXPENSE_AMOUNT_DECIMALS`, `EXPENSE_GROUP_` and `EXPENSE_DEPARTMENT_` with `NOT_FOUND`, `ARCHIVED`, `EXISTS`, `LIMIT`.

## Rollout and recovery

Migration `20270104000000_expenses` adds five tables and three enums and changes nothing else, so the running code is not affected by it. Apply it before deploying the new code: the shop purge deletes from the new tables. The flag is off, so no number changes until it is switched on per store. To go back, switch the flag off or deploy the earlier code. The tables can stay; dropping them loses what merchants entered, so that is not part of a rollback. The earlier code can still delete a store, because the new rows go with it.
