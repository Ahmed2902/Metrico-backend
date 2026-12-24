# Expenses

Contract v1.0 for AHM-324. It extends the existing costs (AHM-182): there is no second cost engine. Nothing here is built yet.

A merchant records every payment the business makes, payroll included, once or repeating, for example "5,000 salary for department X every month on day 28". All paths are under `/v1/stores/:storeId/costs`. Reads need `viewMoney`, writes `editCosts`, as for costs today.

## The idea
The unit is one **payment**. It covers one **period**.
- **Profit** counts the payment spread over the days it covers, whether it is paid or not.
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
- Repeat, kind and start cannot change: end the expense and add a new one.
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

**Hints** are keys and never stop a save: `ADS_ALREADY_COUNTED`, `COURIER_ALREADY_COUNTED`, `PAYMENT_FEES_ALREADY_COUNTED`, `STOCK_ALREADY_PLANNED`, `SAME_NAME_EXISTS`. The first four need a matching word in the name (English or Arabic) and that source in the store.

**Removing.** Delete only when nothing was paid or taken as paid and no past month is touched; else 409 `EXPENSE_HAS_PAST`, and the merchant ends it. Proposed exceptions, see "Open". Old one-off costs are removed as today.

**Limits.** Amount above 0 and up to 1,000,000,000. 500 active expenses, 50 groups, 100 departments. Lists: up to 100 rows a page.

## Covered periods

1. **First payment:** the first pay day on or after `startDate`. ONCE, WEEKLY and BIWEEKLY: `startDate` itself.
2. **Period:** ONCE = that day. WEEKLY / BIWEEKLY = the payment day and the next 6 / 13 days. MONTHLY = its calendar month. QUARTERLY / YEARLY = 3 / 12 calendar months, starting with the month of the first payment.
3. **First part-period:** days before `startDate` are cut off, and the full amount is spread over the rest. Nothing is pro-rated; the merchant can change that one payment.
4. **End:** no payment after `endDate`. The last payment still covers its whole period. Cutting it would rewrite earlier months: a yearly cost ended in June would double January to May.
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
| 12 | 3,000 quarterly from 10 Jan 2026, day 10 | 81 days, 57×37.04 + 24×37.03: Jan 814.88, Feb 1,037.12, Mar 1,148.00. Next 10 Apr covers Apr–Jun |
| 13 | 12,000 yearly from 1 Jan 2026 | 245×32.88 + 120×32.87 = 12,000.00; January 1,019.28. In 2028: 252×32.79 + 114×32.78 |
| 14 | Yearly from 29 Feb 2028, day 29 | Next payment 28 Feb 2029 |
| 15 | 250 once on 5 Mar | 250 that day, nothing on any other day |
| 16 | JPY 1,000 over 31 days | 8×33 + 23×32 = 1,000 |

## Answers

```ts
type Status = 'LATE'|'DUE_SOON'|'UPCOMING'|'PAID'|'SKIPPED';
type Money = { amount: number; currency: string; storeAmount: number|null; reason: string|null };
type Payment = { expenseId: string; name: string; kind: 'EXPENSE'|'CASH_ONLY'; periodStart: string;  // key of the payment
  date: string; covers: {from:string;to:string}|null;                        // null for CASH_ONLY
  planned: Money; paid: (Money & {date:string})|null; paidAssumed: boolean; changed: boolean; status: Status };
type ExpenseInput = { name: string; kind: 'EXPENSE'|'CASH_ONLY'; amount: number; currencyCode?: string;
  groupId: string|null; departmentId: string|null; paidTo: string|null; notes: string|null;
  repeat: 'ONCE'|'WEEKLY'|'BIWEEKLY'|'MONTHLY'|'QUARTERLY'|'YEARLY';
  payDay: number|null; startDate: string; endDate: string|null; trackPayments: boolean };
type Expense = ExpenseInput & { id: string; currencyCode: string; category: 'OPERATIONS'|'MARKETING'|'OTHER'|null;
  groupName: string|null; departmentName: string|null; state: 'ACTIVE'|'ENDED'|'REMOVED';
  nextPayment: Payment|null; nextChange: {fromDate:string;amount:number}|null; canDelete: boolean; hints: string[] };
```

| Call | Body or query | Answer |
|---|---|---|
| `GET /expenses` | `state, kind, groupId, departmentId, page, limit` | `{ currency, today, items: Expense[], withoutPaymentDay: Array<{costKey,name,category,amount,currency}>, pagination }` |
| `POST /expenses/preview` (saves nothing) | `ExpenseInput` | `{ payments: Payment[] (next 6), pastMonths: {count, amount: number\|null}, hints }` |
| `POST /expenses` | `ExpenseInput & { clientRequestId? }` | 201 `Expense`; repeat 200 |
| `GET /expenses/:id` | | `Expense & { versions }` |
| `PATCH /expenses/:id` | `{ name?, paidTo?, notes?, trackPayments? }` | `Expense` |
| `POST /expenses/:id/changes` | `{ fromDate, amount?, currencyCode?, payDay?, groupId?, departmentId? }` | `Expense` |
| `POST /expenses/:id/end` | `{ endDate }` | `Expense` |
| `DELETE /expenses/:id` | | `Expense`, or 409 `EXPENSE_HAS_PAST` |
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
  groups: Array<Part & {id:string|null; name:string|null}>; departments: Array<Part & {id:string|null; name:string|null}> }

// Added to GET /business-performance/money on total and comparison.total, flag on only: the cost of the days in the range
expenses: { byGroup: Array<{id:string|null; name:string|null; category:string; amount:number|null; knownAmount:number; notConverted:number}>;
            byDepartment: Array<{id:string|null; name:string|null; amount:number|null; knownAmount:number; notConverted:number}> }
```

- **The two totals differ on purpose.** A yearly 12,000 paid in January is 12,000 in the January **payments** and 1,019.28 in the January **cost**. The screens need two different labels.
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
| `Expense` | `clientRequestId?`, `kind`, `repeat`, `name`, `paidTo?`, `notes?`, `startDate`, `endDate?`, `trackPaymentsFrom?`, `replacesFixedCostKey?`, `replacesFromMonth?`, `voidedAt?`, `voidedByUserId?`, `createdByUserId?`, `createdAt`, `updatedAt` | Unique (`storeId`,`clientRequestId`), (`storeId`,`replacesFixedCostKey`), (`id`,`storeId`). CHECK end ≥ start; both `replaces*` set or neither. Index (`storeId`,`voidedAt`,`startDate`) |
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

## Open
| Question | Proposal |
| --- | --- |
| A mistyped expense with a past start is "taken as paid" at once and could never be removed | Allow removal on the day it was entered, and of a one-time expense at any time, unless it was marked paid by hand |
| A yearly cost: by days (12,000 gives January 1,019.28 and February 920.64) or 1,000 each month? | By days: "in the days it covers" |
| A salary paid on the 1st for the month before | It counts in the month of the payment. An option "covers the month before" can come later without changing data |
| Skipping or changing a past payment that is not tracked | Allowed: a fact about that one payment, like the real amount |
