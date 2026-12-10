# Timezone authority and daily schedule contract

Rules: TZ-01..TZ-05, SYNC-07, SYNC-08. Fixture: FXT-TZ-001
(`tests/modules/intelligence/core/timezone-schedule.fxt-tz-001.test.ts`). Issue: AHM-87.

1. **Authority (TZ-01).** The store's IANA timezone decides local day, week and month
   boundaries and the daily usage-budget reset (SYNC-07). The budget reset boundary is the
   store-local midnight; it is not the 03:00 sync trigger.
2. **Persistence (TZ-03).** Instants are stored in UTC. Convert to the store timezone only for
   display, calendar grouping and schedule calculation.
3. **Weeks (TZ-04).** Reporting weeks run Sunday through Saturday in the store timezone
   (`reportingWeekWindow`, `startOfReportingWeek`). Months use `reportingMonthWindow`.
4. **Daily sync (TZ-02, SYNC-08).** Every enabled daily sync runs at 03:00 store-local:
   Shopify, Bosta, Meta, TikTok, Google Ads and the FX reference-rate refresh. No provider has
   its own schedule. Webhooks stay real-time and are never shifted into this schedule.
5. **DST (TZ-05).** `dailySyncInstant` / `nextDailySyncInstant` use the IANA implementation,
   never a fixed UTC offset.
   - 03:00 does not exist on the local date: run at the next valid local instant that date
     (the transition instant), reported as `gap-shifted`.
   - 03:00 occurs twice: run once, at the first occurrence, reported as `repeated-first`.

All helpers live in `src/modules/intelligence/intelligence.dates.ts`, the single
calendar-boundary implementation for reporting consumers.

## Examples (03:00 store-local daily sync)

| Store timezone   | Local date | UTC instant          |
| ---------------- | ---------- | -------------------- |
| Africa/Cairo     | 2026-01-15 | 2026-01-15T01:00:00Z |
| America/New_York | 2026-01-15 | 2026-01-15T08:00:00Z |
| America/New_York | 2026-07-15 | 2026-07-15T07:00:00Z |
| Asia/Tokyo       | 2026-01-15 | 2026-01-14T18:00:00Z |

DST edge cases (New York, 2026): local 02:30 on 03-08 does not exist and resolves to
07:00Z (03:00 EDT); local 01:30 on 11-01 occurs twice and resolves to the first, 05:30Z.
