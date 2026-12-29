# Scheduled email delivery of reports (AHM-219)

Send a report to named people on a schedule. All under `/v1/stores/:storeId/report-schedules`; members can read, owners and admins change.

| Method | Path | |
| --- | --- | --- |
| GET | `/` | Schedules with `nextSendAt`, `lastRunAt`, `lastResult` (SENT / SENT_PARTIAL / FAILED / SKIPPED_BLOCKED), `lastError`, recipients. |
| POST | `/` | `{ reportType, frequency, weekday?, dayOfMonth?, sendTime 'HH:MM', format, memberUserIds[], externalEmails[] }` |
| GET | `/emails` | For Settings: `{ canSend, emails[], unsubscribed[], weekly, monthly }`; `canSend` is false when the server has no Resend key or sender; each switch has `on`, `scheduleId`, `nextSendAt`, `lastResult`. |
| GET | `/emails/preview?report=weekly` | The next weekly or monthly email as it would look now: `{ report, period, subject, text, html, content }`. Nothing is saved or sent. Needs `viewMoney`. Every GET here works with demo data. |
| PUT | `/emails` | `{ emails[1..10], weekly, monthly }`. The switches are the store's own weekly and monthly review schedules: made from the ready-made report when missing, paused when off. The address of a team member is saved as that member. |
| GET/PATCH/DELETE | `/:scheduleId` | PATCH accepts any field plus `enabled` (pause/resume). Recipient lists are replaced as a set. |
| POST | `/:scheduleId/run` | Send now (202). Goes through the same queue, retries and history. 10 per hour. |
| GET | `/:scheduleId/deliveries` | History: due time, status, attempts, result, reason, period. |

Public, no sign-in: `POST /v1/public/report-schedules/unsubscribe/:token` (one click, `{ unsubscribed: true }`). The email links to
`${FRONTEND_URL}/unsubscribe/reports/<token>`, which should call it; the email also carries `List-Unsubscribe` and `List-Unsubscribe-Post`
headers so mail clients can unsubscribe themselves. It is a POST on purpose: mail scanners open GET links.

## Rules

- **When.** `sendTime` is a store-local wall-clock time. `frequency`: DAILY, WEEKLY (`weekday` 1 Monday to 7 Sunday), MONTHLY (`dayOfMonth` 1 to 31, clamped to
  the month's length). Each send is resolved to a UTC instant on its own date, so daylight saving moves the UTC time but never the local one; a time that
  does not exist that day is sent when the clocks jump, and one that happens twice is sent the first time (tested for New York and Cairo).
- **Period.** Whole completed store-local days before the send date: daily is yesterday, weekly the 7 days before, monthly the previous calendar month.
  If a snapshot of that period already exists it is reused rather than duplicated.
- **Content.** A snapshot is made through the reports module (09.1). The email has headline figures (a missing one reads `Unknown`), then either the PDF
  attached (`EMAIL_PDF`) or a 30-day public link (`EMAIL_LINK`). The lines of a section and their words come from `reports/section-view.ts`, the same for email and PDF.
- **Outside addresses** get the report without what the store keeps for itself: what to do next and what was decided, in the email and in the PDF.
- **Partial.** A partial report is still sent; the subject starts with `Partial:` and the first lines say what is missing and why. Result `SENT_PARTIAL`.
- **Blocked.** If nothing can be produced, recipients get nothing; the store's owners get an email saying why; result `SKIPPED_BLOCKED` with the reasons.
- **Retries.** A failed send is retried after 5, 10, 20 and 40 minutes (5 attempts). People already emailed are remembered, so a retry never sends twice to the
  same person (and each email has a per-recipient idempotency key). After the fifth failure the delivery is `FAILED` and the schedule shows `lastResult: FAILED`
  with the reason, which never contains an address. The next scheduled send still happens.
- **Missed sends.** If the worker was down, a due schedule sends once and then continues from now; old occurrences are not replayed.
- **Exactly once.** A due time becomes one delivery (unique on schedule + due time, rows locked with SKIP LOCKED), so two workers cannot double-send.
- **Recipients.** Store members (address read from the account at send time; someone who left the store is skipped, and so is a Viewer, who may not see money, also when their address was typed as an outside one; adding a Viewer answers 400
  `REPORT_SCHEDULE_VIEWER_RECIPIENT`) and up to 10 outside addresses. Outside
  recipients get an unsubscribe link; after unsubscribing they get nothing more, and that survives edits to the list.
- **Limits.** 20 schedules per store.
- **Worker.** Runs as the event-driven `reportSchedules` task: it is woken at the earliest next send or retry (the `metrico_next_work_deadline` function was
  extended), and re-signalled when a schedule is created or changed.
- **Privacy.** Outside addresses are deleted with their schedule and with the store (cascade, including `shop/redact`).

Migration `20261228000000_report_schedules` is written, not applied. It also replaces `metrico_next_work_deadline` (the old body plus one branch).

## Ready-made reports
`GET /templates` lists them (`report-templates.ts`), each under a `group`: BUSINESS (daily brief, weekly and monthly review), MONEY (morning profit, monthly profit and loss, month-end pack),
ADS (weekly ads report), STOCK_AND_PRODUCTS (weekly stock and reorder, weekly product profit), CUSTOMERS (monthly customers), DELIVERY (weekly refusals). `available` is false with an
`unavailableReason` when a courier, an ad account or the profit and loss is missing; turning one on or asking for a sample then answers 409 (`REPORT_TEMPLATE_NEEDS_COURIER`, `_NEEDS_ADS`,
`_NEEDS_PROFIT_AND_LOSS`). The lists of a sheet show five rows in the email; the PDF and the page have up to 25.
