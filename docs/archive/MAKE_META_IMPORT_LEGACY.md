# Test Make → Meta Insights → Metrico

Prepared for the October 19, 2026 test. No Meta campaign creation or advertising spend is required. Use Make’s free allowance and **Run once**; keep scheduling off. This test does not send CAPI/pixel events.

## 0. Deploy the receiver first

1. Merge/deploy backend PR [#177](https://github.com/Ahmed2902/ShopifyBackend/pull/177), then frontend PR [#123](https://github.com/Ahmed2902/metrico-frontend/pull/123), after their checks pass. These existing PRs now include this optional test receiver. Nothing was merged or deployed by the implementation agent.
2. The backend’s existing migration-first deployment applies `20261018183000_automation_meta_import`. No Make client ID, Meta developer credentials or new environment secret is required. Keep the existing API URL, database, Shopify, authentication and rate-limit configuration.
3. Open Metrico from Shopify Admin with the owner/admin account and an active trial/subscription. Open **Connections** (`https://metrico.live/app/integrations`).
4. Find **Import Meta reports through Make** → **Open import setup** → **Create import key**.
5. Click **Copy Authorization value**. This copies `Bearer mtr_import_…`. Save it directly into Make’s Credentials field below. The key is shown only now. Losing it means creating a replacement; replacement invalidates the previous key immediately.

The receiver URL displayed in Metrico follows the configured backend origin. For the current deployment it should be `https://api.metrico.live/v1/automation/meta-insights`. Prefer the UI’s Copy URL buttons if testing a preview environment.

## 1. Prove Make can reach Metrico, without Meta

1. Sign in at https://www.make.com/ and create a blank scenario named **Metrico receiver check**.
2. Add **HTTP → Make a request** (current HTTP version 4).
3. Set **Authentication type → API key**. In **Credentials**, add a keychain:

   | Make field | Value |
   | --- | --- |
   | Name | Metrico import — your store |
   | Key | Paste the complete value copied from Metrico, including `Bearer ` |
   | API key placement | In the header |
   | API key parameter name | `Authorization` |

4. Configure the request:

   | Make field | Value |
   | --- | --- |
   | URL | `https://api.metrico.live/v1/automation/meta-insights/check` |
   | Method | `POST` |
   | Headers | Leave empty; Credentials supplies Authorization |
   | Query parameters | Leave empty; never put the key in the URL |
   | Body content type | `application/json` |
   | Body input method | `JSON string` |
   | Body content | `{}` |
   | Parse response | Yes, if shown |
   | Return error if HTTP request fails | Yes, if shown |
   | Pagination | None |

5. Save the module and click **Run once**.
6. Open its output bubble. Expect HTTP **200** and:

   ```json
   { "ok": true, "receiver": "metrico", "kind": "connection_check", "savedRows": 0 }
   ```

7. Back in Metrico, click **Refresh import status**. **Receiver last checked** should update. There must still be **no imported report rows**.

This proves Make → Metrico authentication and transport only. It does **not** prove Meta connected, that company verification was avoided, or that any advertising data exists.

If using HTTP legacy/version 3, use its Make a request module with the same URL/method, `Authorization` header containing the same `Bearer …` value, Body type Raw, Content type JSON/application-json and Request content `{}`. Version 4’s dedicated keychain is preferred.

## 2. Test the independent Meta account

1. Create a second blank scenario named **Meta daily report → Metrico**. Keep scheduling off.
2. Add **Facebook Insights → Get Insights**. This is the Insights app, not Facebook Pages, Lead Ads, Conversions API or a generic HTTP call to Meta.
3. Under Connection, select **Create a connection**. Use the standard Make connection. **Leave Show advanced settings/custom client credentials off.** Do not enter Metrico’s Meta app ID/secret or generate a developer token.
4. In the Facebook authorization window, sign in with the independent account you want to test. It should not need to be added as a developer/tester of Metrico’s Meta app. That Facebook account still needs access to an existing ad account/business portfolio. A personal profile with no accessible advertising assets is not enough to test an ad-report import.
5. Authorize the requested Make access to the intended assets. Select the ad account inside the module. Do not create a campaign, add a payment method or spend money for this test.
6. Configure the report:

   | Report setting | Value |
   | --- | --- |
   | Object/ad account | The selected ad account |
   | Level | `Account` / `Ad account` (API value `account`) |
   | Date preset/time range | `Yesterday` |
   | Time increment | `1` / one day |
   | Breakdowns | None |
   | Action breakdowns | None |
   | Filters | None |
   | Fields | `account_id`, `account_name`, `account_currency`, `date_start`, `date_stop`, `spend`, `impressions`, `clicks` |

   Some output fields can be included automatically rather than appearing as selectable fields. Inspect the output after running. Their API names above are the mapping reference.

7. Click **Run once** and inspect the output. Record whether Facebook authorization completed and whether the intended account was listed.

**If Meta returns no bundles:** this can be expected for a new account with no activity yesterday. Try **Last 7 days**, keeping **Time increment = 1** and all other settings unchanged. If there is still no activity, stop at “Meta authorization succeeded; report data unavailable.” Do not invent metrics or fill absent values with zero. You can test report transport later with an account/date that actually has data.

**If Facebook asks for identity/company documents, or Make requires payment:** stop and record the exact request. That is a real test result. This feature does not promise to bypass account-specific requirements. Do not add custom developer credentials to try to make the result look successful.

## 3. Forward the real report to Metrico

Only continue when Get Insights produced an account/day output bundle.

1. Add **HTTP → Make a request** after Get Insights. Each output bundle should produce one HTTP request; do not aggregate the numbers across days or accounts.
2. Select **Authentication type → API key**, and select the Metrico keychain created in step 1.
3. Set URL to `https://api.metrico.live/v1/automation/meta-insights/daily`, Method POST, no query parameters, Body content type `application/json`, Body input method **Data structure**. Keep HTTP error reporting on and pagination off.
4. In Body structure choose **Add**, name it **Metrico daily Meta report v1**, then **Generate** from the sample below. The sample is deliberately old and cannot be imported successfully. It is only for generating field types:

   ```json
   {
     "version": 1,
     "level": "account",
     "account_id": "123456789",
     "account_name": "DATA_STRUCTURE_SAMPLE",
     "account_currency": "USD",
     "date_start": "2000-01-01",
     "date_stop": "2000-01-01",
     "spend": "0",
     "impressions": "0",
     "clicks": "0",
     "observed_at": "2000-01-01T00:00:00.000Z"
   }
   ```

5. Save the structure. Map **every** body value as follows; do not leave sample dates or metrics in place:

   | Metrico field | Make value |
   | --- | --- |
   | `version` | Fixed number `1` |
   | `level` | Fixed text `account` |
   | `account_id` | Get Insights → Account ID / `account_id` |
   | `account_name` | Get Insights → Account Name / `account_name` |
   | `account_currency` | Get Insights → Account Currency / `account_currency` |
   | `date_start` | Get Insights → Date Start / `date_start` |
   | `date_stop` | Get Insights → Date Stop / `date_stop` |
   | `spend` | Get Insights → Spend / `spend` |
   | `impressions` | Get Insights → Impressions / `impressions` |
   | `clicks` | Get Insights → Clicks / `clicks` (all clicks, not link clicks) |
   | `observed_at` | Make expression `formatDate(now; "YYYY-MM-DDTHH:mm:ss.SSSZ"; "UTC")` |

   Select mapped tokens from Make’s mapping panel. Do not type the labels “Account ID” or “Spend” as literal values. Use the JSON data-structure editor so names containing quotes are correctly escaped. Numeric metrics may be sent as strings; no `ifempty(...; 0)` fallback is permitted.

6. Save. Click **Run once** on the whole scenario.
7. Open HTTP output. Expect HTTP 200 with `ok: true`, `kind: daily_snapshot`, `status: saved`, `savedRows: 1`, the account ID and date. A retry of an identical observation may return `status: duplicate_or_older`, `savedRows: 0`; that is successful idempotent delivery.
8. Back in Metrico → Connections → import setup → **Refresh import status**. Confirm the correct account/date/currency/spend/impressions/clicks. Compare the values with the Make Get Insights output for that exact day.
9. Run the scenario again. The same account/day row must update or remain unchanged; row count and spend must not be added twice. A seven-day query can produce up to seven daily rows per account.
10. Leave both scenarios unscheduled for the initial test. A later daily schedule can re-read the last seven days with Time increment 1 to pick up revised Meta reports. This consumes credits for both Meta reads and HTTP deliveries; the free allowance is finite. A daily total limit is not a guarantee of free operation for every merchant.

## 4. Test revocation

1. In Metrico click **Revoke import key**. Existing reports remain visible.
2. Run the receiver-check scenario again. It must fail HTTP **401** with `IMPORT_KEY_INVALID`.
3. Create a new key if continuing. Edit the Make keychain with the new complete `Bearer …` value. All modules sharing that keychain then use the new key.
4. To remove trial imports, use **Delete imported reports and revoke key**. This only affects external imports, not Shopify data. Disconnecting/uninstalling Shopify also revokes the key; reinstallation requires a new key.

## Expected failures

| Result | Meaning / action |
| --- | --- |
| 404 on `/check` | Receiver backend is not deployed, or the URL is wrong. |
| 401 `IMPORT_KEY_REQUIRED` | Missing Authorization header; use API-key placement Header, parameter Authorization. |
| 401 `IMPORT_KEY_INVALID` | Wrong/revoked/replaced key, or pasted without the full value. Create a new one and update the Make keychain. |
| 402 | The store trial/subscription is inactive. |
| 403 `SHOPIFY_INSTALL_REQUIRED` | Shopify is disconnected or installation access is unavailable. |
| 400 validation error | Inspect the response field path. Check required fields, real dates, decimal format, level Account and daily Time increment 1. No extra fields are accepted. |
| 400 `IMPORT_TIME_INVALID` | `observed_at` was hard-coded, is more than seven days old, or is more than five minutes ahead. Map Make’s current UTC time. Report dates must be recent (within two years). |
| 409 `IMPORT_CURRENCY_CONFLICT` | Account currency changed within this import series. Fix mapping; do not substitute the Shopify currency. Clear imported reports only if intentionally starting over. |
| 429 | Rate limit reached. Wait for the Retry-After period and reduce frequency. |
| Meta authorization error or empty account list | Investigate Facebook/Make asset permissions. This is separate from Metrico receiver authentication. |
| Meta connection succeeds, no output bundles | No report evidence for that scope/date. The HTTP step will not run. Do not manufacture a row. |

## What this test proves

- Receiver check succeeds: Make can authenticate to Metrico, without saving invented metrics.
- Independent account authorizes/listed: Make can access that account through its standard connection; Metrico’s own Meta app was not used for this step.
- Real account/day row appears: Meta → Make → Metrico reporting works for the tested scope and fields.
- Re-run/revocation succeed: duplicate protection and key lifecycle work.

It does not prove universal paperwork-free access, unlimited free usage, campaign-level analytics, attribution, ROAS, or CAPI delivery. Incoming reports are external automation data, not independently verified Meta responses. They stay separate from Shopify commerce truth; account timezone is not provided, so no cross-source daily revenue comparison is attempted.

## Official references checked

- [Make Facebook Insights connection](https://apps.make.com/facebook-insights) — custom client credentials are optional.
- [Make Facebook Insights + HTTP modules](https://www.make.com/integrations/facebook-insights/http).
- [Make HTTP version 4](https://apps.make.com/http).
- [Make API-key keychain fields](https://apps.make.com/api-key-authentication-type).
- [Official example template](https://www.make.com/templates/13415-get-insights-from-facebook-ads-and-send-data-to-your-application) — optional reference; its default body is not automatically compatible with this receiver. Follow the explicit mapping above.
- [Make pricing](https://www.make.com/pricing) — confirm the free allowance in your account before enabling a schedule.

No live Facebook authorization or Make workflow was executed by the implementation agent; these are the account-level checks for the merchant test.
