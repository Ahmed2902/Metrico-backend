# Manual Meta token experiment

This experiment checks technical credential and asset access. It does not establish that Metrico is approved to onboard public customers, exempt either party from Meta requirements, or prove advertising attribution/model improvement.

## Before testing

- Open Metrico through your Shopify development store and use an owner/admin account with an active trial or plan that includes Meta.
- Use an app, ad account and dataset that you control or have explicit permission to use.
- To test an independent merchant, use that person's real account and their own developer app/assets. Do not add them to Metrico's developer/tester roles; that would test a different access path. A second app under your existing profile is useful for checking foreign-app tokens, but does not simulate an unrelated merchant.
- You do not need to invent a second personal profile. A Meta business portfolio is an asset container; it does not create a registered company or complete business verification.
- Never paste real tokens or app secrets into GitHub, screenshots, messages or terminal commands. Enter them only in Metrico's password fields over HTTPS.

## Test A: ads reporting with a token issued by your own app

1. Open https://business.facebook.com/settings/ and select or create the test business portfolio. Assign the real person's ad account and website dataset using their actual information.
2. Open https://developers.facebook.com/apps/ and create a separate developer app for the experiment. Select a use case that includes the Marketing API / advertising management; associate the app with the test portfolio if required by the dashboard. Dashboard labels and eligibility vary. If Meta blocks app or token creation with a verification requirement, record that as an experiment result.
3. In that app's basic settings, copy its App ID and reveal its App Secret.
4. Quick test option: open https://developers.facebook.com/tools/explorer/, select this new app, request a user access token with `ads_read`, and authorize the account that can access the test ad account. `ads_management` is optional for managed CAPI setup and tracking-parameter changes. Business/catalog discovery additionally needs `business_management` / `catalog_management`. Request only what you intend to test. Explorer user tokens can be short-lived.
5. Alternative where available: Business Settings -> Users -> System users -> create/select a system user; assign the app and intended ad account/dataset assets; Generate token -> choose this app -> choose available permissions. A token's permissions and the system user's asset assignments are both required. Some portfolios cannot create system users.
6. In Metrico -> Connections -> Meta -> Manual token testing -> Ads reporting token, enter the issuing app's App ID, App Secret and token. Click Verify and save reporting token.
7. Metrico inspects the token with that app's credentials, checks `ads_read` and expiry, and reads accessible ad accounts before saving. Failed validation leaves the previous connection unchanged. A successful replacement resets previous account/catalog selection and disables existing Meta destinations.
8. Choose ad account -> load accessible accounts -> select and save the intended account. Catalogs are optional.
9. Connection details and report refresh -> Refresh campaign reports. Compare identifiers and metrics with the same account and date range in Ads Manager. An empty account can validate access but cannot verify spend/ROAS calculations. No paid campaign is required simply to test the connection.

## Test B: CAPI without an ads-reporting connection

1. Open https://business.facebook.com/events_manager2/ and select the intended website dataset/pixel.
2. In Settings -> Conversions API -> direct/manual setup, generate an access token if your account has that option. Copy the dataset/pixel ID. If the option is unavailable, check the account's dataset permissions and Meta's displayed requirements.
3. Open that dataset's Test events tab and copy its test event code.
4. In Metrico -> Connections -> Meta -> Manual token testing -> Server events token, enter the dataset ID, CAPI token and test event code. Click Save CAPI token in preview.
5. Saving alone does not validate the token. Click Send Meta test event. This sends a separate synthetic diagnostic with a test code, without creating a Shopify order or counting it as a real purchase.
6. Confirm the displayed `metrico-test:...` event ID appears in the same dataset's Test events tab. HTTP acceptance alone does not establish attribution or production approval.
7. For a checkout test, use Metrico's Testing page if enabled. Supply the Meta test code, create a development-store test checkout using a Meta-tagged landing link, select the imported order and run the checkout test. Inspect the receipt and the same event ID/value in Meta. Do not expect an organic order without eligible Meta source evidence to route to Meta.

The manual CAPI endpoint always saves the destination in SHADOW/preview mode, including when replacing an existing destination. Live sharing requires the existing explicit activation/overlap-review workflow. Do not enable overlapping live senders during this experiment.

## Interpreting outcomes

| Result | What it establishes |
| --- | --- |
| Reporting token verified | The token was valid, had `ads_read`, and could list at least one ad account at that moment. |
| Hierarchy/insights sync succeeds | The tested token/account can read those endpoints. Check real data separately. |
| CAPI test event accepted and visible | The supplied token can send a test event to that dataset. |
| Permission, verification or asset error | The specific account/app/token remains blocked; copying the token did not remove that restriction. |

## Implementation notes

- `POST /v1/stores/:storeId/integrations/meta/manual-token`: `{ appId, appSecret, accessToken }`.
- `POST /v1/stores/:storeId/integrations/meta/manual-capi`: `{ datasetId, accessToken, testEventCode }`.
- Both endpoints require authentication, store membership, owner/admin role and Meta billing entitlement, with a shared per-store rate limit.
- Advertising credentials use an encrypted, versioned payload in the existing secret column. Existing OAuth tokens remain compatible; no database migration or new deployment variable is required.
- Graph requests use the issuing app's secret for `appsecret_proof`. Credentials are never included in success responses.
- A manually configured CAPI destination uses its own encrypted token independently of the reporting connection.

Official references: https://www.postman.com/meta/facebook-marketing-api/collection/0zr4mes/facebook-marketing-api-mapi and https://developers.facebook.com/documentation/ads-commerce/conversions-api/set-up-conversions-api-as-a-platform .
