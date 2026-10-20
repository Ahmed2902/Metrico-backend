# Meta insights through Windsor

This adds Windsor as a separate Meta reporting source. Native Meta/TikTok reporting, Shopify webhooks and storefront UTMs/click IDs are retained. Make and manual test endpoints have been removed. Conversion delivery is locked off on the backend, including all provider sends, queue processing and browser dispatch instructions.

## Operator setup

1. In Windsor, obtain the operator account's API key from Settings/API Access.
2. Set `WINDSOR_API_KEY` on the backend Container App only. Do not use a
   `NEXT_PUBLIC_` variable or ask merchants for this key.
3. Deploy the backend and apply Prisma migrations before deploying the frontend.
   The key is optional: omitting it leaves the Windsor card unconfigured and does
   not introduce another mandatory production startup variable.

## Merchant flow

Connections → Meta via Windsor → Connect Meta opens a unique external co-user
authorization link. The merchant signs into their Facebook account, authorizes
the relevant assets, selects an account and clicks Finish in Windsor. Metrico
checks completion every 15 seconds for up to five minutes while the original
page is visible. A manual Check connection is available after polling stops or
after reopening Metrico. The connection session expires after 30 minutes.

Only accounts returned for that link's server-stored token can be selected.
Windsor may omit the token echo on older account records. In that case Metrico
uses the documented server-side `access_token` filter and checks that a random,
unrelated token returns no accounts before accepting the filtered response.
An explicit mismatched token or an ignored filter still fails closed. Display
names are never used to associate a merchant with an account. This adds one
account-list request only to nonempty completion checks with missing echoes;
it adds no reporting requests.
Select an account in Metrico; this enables daily imports. Use Import insights now
for a manual test. Metrico never accepts a merchant-supplied Windsor API key,
authorization token, upstream URL or account list.

## Data and cost

Imports make two bounded reporting requests: native account/day totals and
ad/day observations with campaign/ad set IDs. First import: 28 complete days;
later imports: overlapping seven complete days. Reporting is once daily, with
an atomic three-minute lease and a one-hour cooldown on attempts, including
failed requests. Views only read saved data. Windsor's own caching and plan
limits still apply. Advertising values remain separate from Shopify revenue.
Missing purchase values stay unknown; reach is never summed across ads/days.
Reports are validated for account, date, currency, duplicates and truncation
before being saved in a transaction. Empty results preserve historical rows.

Campaign/ad set/ad views use `/app/ads?source=windsor`, preserving the source and
account scope in hierarchy links. No Windsor rows are silently relabeled native
Meta or merged into retired transport reports. Disconnecting stops Metrico's imports without
revoking a provider account that another store might legitimately use.
Shopify uninstall revokes this store's Windsor binding via a database trigger.

## Validation in the deployed app

1. Sign into Metrico as an owner/admin of the installed Shopify test store.
2. Connect through the new Windsor button with a Facebook account that has no
   Metrico Meta app role. Do not reuse a link created for another store.
3. Click Finish in Windsor; confirm only that session's accounts become selectable.
4. Select an account, import and inspect account ID, currency, dates and report rows.
   An empty response means no rows were returned, not proof of metric coverage.
5. Repeat with a second Metrico store and different Facebook login. Each must
   discover only its own link's accounts, and store A must reject store B's ID.
6. Confirm pause/disconnect stops imports and saved views cause no Windsor calls.

The live link and account response shapes must still be verified using the
operator key. Unsupported responses or contradictory link correlation fail closed with
`WINDSOR_RESPONSE_INVALID` or `WINDSOR_LINK_MISMATCH`; it never falls back to a
global account list. Automated tests cover these contracts with fixtures, not
a claim of completed live merchant onboarding.

Reference: https://windsor.ai/api-documentation/ (external co-user authorization,
co-user-linked-accounts and select_accounts). Ordinary MCP connection links are
not interchangeable with external co-user links.
