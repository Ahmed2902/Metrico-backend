# Urgent alerts (AHM-299)

A short, fixed list of problems checked every hour, five minutes past, instead of once a day. Email only. A store takes part when its `business-alerts` flag is on (default off). The checks read stored data; they never call an ad platform, Shopify or a courier.

| Type | Raised when | At most |
| --- | --- | --- |
| `SPEND_NO_ORDERS` | A campaign spent more than 2× its break-even cost per order today, and neither Metrico's pixel nor the platform credits an order to it | once a day |
| `AD_FUNDS` | An ad account's spending limit is used up, or it has under 1 day of spend left (see `ADS_API.md`) | once a day |
| `REFUSALS` | At least 3 parcels were refused at the door today, and more than 2× the average day of the last 30 days. Courier stores with 7 days of history only | once a day |
| `GUARDRAIL` | Ad spend today is over the daily limit, or the margin or refusal rate over the last 30 days crossed the merchant's limit | spend: once a day. Margin and refusal rate: once a week each, because a 30-day number stays crossed |

Rules that keep it honest:

- An unknown number raises nothing. If orders came in today but none could be traced, "no orders from ads" is not claimed. A campaign without a known break-even is skipped.
- Spend today is what the last ad sync brought. It can only be higher by now, so an alert is never early. **Meta and Google Ads sync once a day, plus manual syncs, so for them `SPEND_NO_ORDERS` and the daily spend limit usually speak only after a sync during the day.** TikTok also sends changes during the day.
- Refusals use the courier's own reason text, which is built against mocked Bosta data until a real account confirms it (AHM-204).

Sending: Owners and Admins. In quiet hours (store time, default 23:00 to 08:00) alerts wait and go out in one email with the first run after. An alert that could not be sent is tried again each hour and expires after 24 hours. The unique key `(storeId, dedupeKey)` in `UrgentAlert` is what stops a second email.

Every alert is also an Advisor finding: `ads_spend_today_no_orders`, `ads_account_funds_low`, `delivery_refusals_spike`, `guardrail_daily_spend_crossed`, `guardrail_margin_crossed`, `guardrail_refusal_rate_crossed`. The findings do not depend on the flag.

## API

`GET /v1/stores/:storeId/urgent-alerts`, every member:

```json
{
  "enabled": true,
  "settings": { "adsNoOrders": true, "adFunds": true, "refusals": true, "guardrails": true, "quietFromHour": 23, "quietToHour": 8 },
  "recent": [{ "id": "…", "type": "AD_FUNDS", "headline": "…", "detail": "…", "screen": "Ads", "status": "SENT", "createdAt": "…", "sentAt": "…" }],
  "recentRestricted": false
}
```

`status` is `PENDING` (waiting), `SENDING`, `SENT` or `EXPIRED`. A Viewer sees only refusal alerts and `recentRestricted: true`.

`PUT /v1/stores/:storeId/urgent-alerts/settings`, Owners and Admins: any of the `settings` fields. Hours are 0 to 23; equal hours mean no quiet time. The main switch stays `PUT /feature-flags/business-alerts`.
