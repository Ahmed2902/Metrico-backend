# Meta connection and Windsor destination

Merchant: Connections → Meta → Connect Meta. This uses Windsor's external
authorization flow, without a merchant Windsor account, team ID or API key.
Each click requests a fresh provider-generated link. Only accounts returned for
that store's encrypted authorization receipt can be selected. One returned account
is selected automatically; several accounts require a choice. The original page
checks completion automatically, including after reopening a pending session.
There is no separate Windsor testing card, import button or backend report worker.

The backend-only `WINDSOR_API_KEY` is still needed to create authorization links
and retrieve the accounts authorized through each link. Reporting delivery is
owned entirely by the Windsor destination, which the operator configures once.

## Destination setup after backend deployment

The deployment migration creates `public.windsor_meta_ads`. Do not select the
historical `WindsorMetaFact` table: its JSON shape is not a Windsor destination.

In Windsor, create a Facebook Ads → Supabase destination with these settings:

| Setting | Value |
| --- | --- |
| Schema | `public` |
| Table | `windsor_meta_ads` |
| Schedule type | Daily |
| Schedule (UTC) | `03:00` |
| Date preset | `last_28d` (complete days) |
| Columns to Match | `account_id,date,ad_id` |
| Data source | Facebook Ads only |
| Account filter | Omit `select_accounts` from the connector URL |

Select exactly these fields in the connector URL / report builder:

```text
date,account_id,account_name,account_currency,campaign_id,campaign,adset_id,adset_name,ad_id,ad_name,url_tags,spend,impressions,clicks,actions_offsite_conversion_fb_pixel_purchase,action_values_offsite_conversion_fb_pixel_purchase
```

Use the Supabase database host, port, database username and database password
from Supabase's Connect panel. The password is a database password, not a
Supabase API key. Enter it only in Windsor's form. Keep SSL enabled. The existing
form's Supabase connection can prefill the non-secret fields.

`received_at` is stamped by the database, so do not include it in requested fields.
Ad ID/date/account form the unique report grain. Account IDs are retained exactly
as Windsor exports them (with or without `act_`) so its matching/replacement
queries keep working. Reads resolve either format through the same verified binding. Do not add device, placement,
country or other breakdowns to this task; they would duplicate ad/day metrics.
Matching on date alone can replace another merchant's data. Never overwrite or
recreate the table: preserve its primary key, checks, delivery timestamp trigger
and RLS configuration. The browser roles have no access to destination rows.
A dedicated database writer role can be granted access only to this table; use
its login details in Windsor if you do not want to use the existing operator login.

Remove the entire `select_accounts=...` parameter from the destination's
Connector URL. Windsor documents that an omitted account filter queries every
connected account for the source. Do not leave a fixed test account ID or comma
list in the URL. This allows newly connected, enabled merchant accounts to be
included without editing Metrico or creating a task per merchant. Windsor plan
and source-account selection limits still apply; this does not bypass them.
Do not set a low `_max_rows` cap on the export.

## How Metrico reads

Windsor writes flat ad/day rows directly to Supabase. Metrico resolves the signed-in
store's authorized account binding before querying these rows. Client account IDs
cannot select another store's data. Uninstall/disconnect removes access even if
the destination retains historical rows. No report-writing or provider-reporting
API code runs inside Metrico. Refresh saved reports reads the database only.

Campaign/ad set/ad totals and daily series sum additive ad/day metrics. Missing
purchase values remain unknown; zero remains zero. Reach/unique metrics are not
available from this single ad-level export and are not summed. Platform-attributed
revenue remains separate from Shopify revenue. A last-delivery timestamp means
rows reached the database, not that Windsor's schedule is healthy or complete.

Historical imported facts remain in the database, without an active importer.
First-party UTMs, click/browser identifiers, Shopify order/refund capture and
attribution remain enabled independently. CAPI stays locked off server-side.

## Authorization errors

The co-user page should let the merchant sign into Facebook, approve access,
choose accounts and click Finish. Links are single-use and time-limited. Never
bookmark/reopen an old link or use a fixed shared link for all merchants.
Start new connection requests a fresh link. If a newly generated link is invalid
on its first opening, this is an unresolved Windsor authorization failure; direct
database delivery does not bypass it. Do not map accounts from a global list to
work around the failure. The exact live cause has not been verified.

References:
- https://windsor.ai/documentation/authorize-via-link-in-windsor/
- https://windsor.ai/api-documentation/
- https://supabase.com/docs/guides/database/connecting-to-postgres
