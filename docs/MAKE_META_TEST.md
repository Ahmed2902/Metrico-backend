> Current integration layout: see [PROJECT_CONSOLIDATION.md](PROJECT_CONSOLIDATION.md). Native Meta/TikTok paths are restored alongside this optional Make transport; Make reports and testing now live at `/app/make-meta/*`. Manual Make credential entry is not enabled on merchant pages. The instructions below describe the earlier transport setup, not public merchant onboarding.

# Test merchant-owned Meta Insights and CAPI through Make

This replaces the earlier account/day key-import setup. That receiver, UI source and provider code remain preserved; the active Connections page uses two merchant-owned Make scenarios.

## Deploy the integration

1. Review backend PR #177 and frontend PR #123. Merge/deploy the backend first, then the frontend. The backend applies migration `20261019110000_merchant_make_meta` through the existing migration-first release process. No Make or Meta credential is put in global environment variables.
2. Publish the changed `stride-pixel` Shopify extension with the existing Shopify app release workflow. Redeploying the API alone does not update an installed extension. The theme browser-signals embed remains inactive; this transport sends server events only.
3. Keep the worker process running and `CONVERSION_DELIVERY_ENABLED=true`. Existing Shopify authentication, encryption key, billing, collector and trusted proxy settings still apply. Keep `SHOPIFY_ENHANCED_MATCHING_APPROVED=false` unless independently approved; this Make transport does not send customer hashes or raw customer fields.
4. Open Metrico from Shopify Admin as a store owner/admin with active billing, then open **Connections → Connect Meta through Make**.

## 1. Connect the merchant's Make workspace

1. The merchant signs in to their own Make account. This is separate from Metrico's developer/test Make account.
2. Make API access requires a supported Make plan. Open **Profile → API access** and create a token with `teams:read`, `connections:read`, `scenarios:read`, `scenarios:write`, `scenarios:run`. The token grants the backend access to that Make workspace; keep it private.
3. In Metrico select the region matching the Make URL (`eu1`, `eu2`, `us1` or `us2`). Enter the team ID shown in the workspace URL and the API token. Click **Connect my Make workspace**. This is one-time connector configuration, not manual entry of analytics data.
4. Metrico verifies access and stores the token encrypted. It never displays or returns the saved token. No account, pixel or Facebook connection from Metrico's test setup is reused.

## 2. Create and authorize the two scenarios

1. Click **Create my two Make scenarios**. Metrico creates inactive, on-demand drafts with unbound Facebook connections and assets. Creation consumes API requests, not a reporting/CAPI execution. Do not use the previously built developer test scenarios as production defaults.
2. Click **Open my Insights scenario**. Open the first **Facebook Insights → Get Insights** module. Beside Connection click **Add** and sign in with the merchant's Facebook login. Use Make's standard authorization; do not enter Metrico's Meta app ID/secret. Choose the merchant's business and ad account using Make's native selectors.
3. In the second Insights module choose the same connection, business and ad account. Keep the template's fields, level, daily increment, aggregation, limits and mappings unchanged. The first query is account/day; the second is ad/day.
4. Click **Open my CAPI scenario**. In **Facebook Conversions API → Send Events**, create the merchant's own Facebook Business Extension connection. Complete Make's Meta authorization, then explicitly select the intended pixel in Pixel ID. Do not leave the pixel implicit. This connection is separate from the Insights connection.
5. Save both scenarios. Set scheduling to **On demand**, then turn both scenarios on. On demand does not create a repeating Make schedule; Metrico controls executions.
6. Back in Metrico click **Verify my Meta connections**. Expected: the merchant's ad account and pixel appear. Verification reads configuration and checks team ownership, connection type, account consistency and exact template mappings; it sends no shopper data and runs no report.

Make is an authorization bridge, not a bypass for Meta's asset permissions, identity checks or account-specific requirements. If Make or Meta asks for additional setup, complete it in their native flow. An account without an accessible ad account/pixel cannot complete this test.

## 3. Test reporting

1. Click **Test Insights import** once. The first import requests 28 days; later imports refresh the last seven days to catch revised attribution.
2. Compare an exact account/day and ad/day with Make's output/Ads Manager using the same account attribution settings and impression reporting time. Dates are Meta account calendar dates; Metrico does not relabel them as Shopify's timezone.
3. Verify account currency, spend, impressions and clicks in **Saved data & usage**, then open **Meta Ads** in the sidebar. Campaign, ad-set and ad pages and detail links should open with the imported values; they must not return 404. **CAPI events** opens the live delivery ledger, and **Meta testing** opens the active Make connection/test controls. Actions, action values, conversion values, hierarchy IDs/names, video metrics and ranking fields are retained when returned.
4. A new account can return zero rows successfully. Metrico reports that explicitly, retains history and creates no fake zero metrics. A rate-limited/failed/partial query is not an empty successful snapshot. A 1,000-row cap rejects the result rather than importing a partial series; larger accounts need a narrower/custom pagination design before production enablement.
5. Replays replace an account/entity/day snapshot; they do not add spend twice. Refreshing saved status or revisiting the page makes no Make calls. Manual successful refreshes have a one-hour cooldown; all report attempts are capped at three per UTC day. Enable **Import reports once daily** only after testing.

## 4. Test CAPI without real shoppers

1. Open **Meta Events Manager → the verified pixel → Test events** and copy the real test event code.
2. Enter it in Metrico's **Meta test event code** field and click **Send synthetic CAPI test**. The code is transient and never saved or included in live deliveries.
3. Expect a Meta acknowledgement with exactly one received event and the same stable event ID. Find the synthetic **PageView** in Meta Test Events. No shopper, real order or real purchase revenue is fabricated by this test.
4. An HTTP 200, filtered-out request or missing acknowledgement does not count as delivery. The synthetic test establishes connectivity, not real matching quality, real purchases, attribution accuracy or complete production readiness.
5. Test attempts count against usage limits. At most five synthetic attempts are allowed per UTC day before live traffic; do not repeatedly run the same test.

## 5. Enable permitted live purchases

1. Enable the Metrico Shopify pixel using the storefront analytics panel and publish the extension change. Use a development store for a controlled checkout; the synthetic connection test alone does not exercise purchase facts or consent.
2. Verify marketing, analytics and data-sharing consent. With the merchant's Make CAPI enabled, the collector retains permitted Meta click/browser IDs, browser user agent and trusted collector IP. The existing encrypted retention and withdrawal rules remain. Without this Make binding, matching data and advertising permission are stripped; all five safe UTMs remain usable for analytics.
3. Before enabling Metrico CAPI, disable other browser and server trackers for the same pixel, including Shopify's native Meta tracking. Confirm this in Metrico. Disabling only another CAPI sender is insufficient when an unrelated browser pixel uses different event IDs. Metrico cannot automatically reconcile those providers' event IDs. It does not load a browser Meta pixel in this release.
4. Enable **Send permitted purchases through CAPI** and save. Default: purchases only, maximum 100 attempted events per UTC day. Change the cap to suit your Make plan. Four funnel events are available as an explicit higher-usage opt-in: PageView, ViewContent, AddToCart and InitiateCheckout.
5. Complete a consented, Meta-eligible storefront journey and checkout. Purchase facts come from Shopify, not a browser's claimed value. The existing paid-touch routing deliberately skips organic/unqualified events; it never sends every store order simply because a destination exists. Permitted customer matching fields are not sent through the unverified Make hashing path.
6. Inspect the conversion ledger counts in Metrico and Make execution history. A delivery is marked successful only after the matching Meta acknowledgement. Stable event IDs survive retries. Disconnect, consent withdrawal, Shopify uninstall, billing loss and paused sharing stop dispatch. Uncertain runs are delayed before retry; Make may continue running after its responsive API times out.
7. Turn on the other four events only when you accept the added usage. Event/run caps count attempts, not exact credits: Make may bill multiple modules and provider pagination. Check Make's own usage dashboard.

## Recovery and tenant isolation

- **Disconnect Make** stops Metrico reads/writes and clears the saved credential. It preserves reports and the merchant's scenarios/connections. Revoke the API token in Make as well if it was exposed.
- Reconnecting requires new authorization/configuration and verification. Changing ad account or pixel resets the CAPI test and live switches.
- Keep API tokens and Meta Test Events codes out of screenshots and support messages. Saved status contains neither.
- A second merchant must connect their own Make workspace and authorize their own Meta assets. Both scenarios are dedicated to that store, and the same zone/scenario cannot be bound to a second store. Test with two stores before public rollout.
- On `MAKE_TEMPLATE_CHANGED`, restore the template mappings. On `MAKE_REPORT_TRUNCATED`, leave automatic reporting paused. On `MAKE_RATE_LIMITED`, wait and reduce usage. No automatic loop retries a report repeatedly during an allowance failure.

## Explicit current coverage

The connection provides daily account/ad reporting, native Meta action/conversion metrics and video/ranking fields, consented browser matching and five server event types. Shopify commerce findings, returns/refunds, stock analysis and UTMs remain independent. Creative body/assets, budget/status management, cross-day deduplicated reach and customer enhanced matching through Make are not implemented. Existing native provider and richer draft scenario code is preserved for future work; those features are not claimed as restored by this integration.

Automated verification covers parsing, mapping tampering, acknowledgement handling, tenant authorization, migration isolation/revocation, consent/UTM capture and desktop/mobile setup. Live merchant Make API provisioning, independent Meta authorization, a real Meta Test Events acknowledgement and a controlled purchase remain required acceptance tests after deployment. No live customer conversion was sent by the implementation work.
