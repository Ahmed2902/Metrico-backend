# Make HTTP Meta Insights proof of concept (single test store)

This is an **internal HTTP transport test**, not a merchant onboarding solution.
It uses the existing Meta connection in Make scenario `8048150`; its Facebook
account and ad account are configured in Make, not selected by Metrico users.

## Deployment configuration

Configure these **backend-only** environment variables in the Azure Container App
that hosts the Metrico API:

- `MAKE_HTTP_POC_WEBHOOK_URL`: the exact HTTPS webhook URL for Make scenario
  [Metrico | HTTP Meta Insights Proof-of-Concept](https://eu1.make.com/3246753/scenarios/8048150).
  Get the URL in Make; **do not paste it into Git, the frontend, browser storage, or logs**.
- `MAKE_HTTP_POC_STORE_ID`: the UUID of the **one** Metrico development store
  allowed to run the test, from its authenticated Metrico store session.
- `MAKE_HTTP_POC_ACCOUNT_A_ID=2643291656090778`: original Meta test ad account.
- `MAKE_HTTP_POC_ACCOUNT_B_ID=2288403371955039`: separate Meta login, the
  **Metrico** business → **capi first test** ad account. The backend
  independently validates the ad account ID on every returned report row.
  Keep these distinct; same-account configurations are rejected.

The feature stays invisible if either variable is absent or the store ID does
not match. The backend validates that the URL is an opaque HTTPS
`hook.eu1.make.com` webhook. No frontend environment changes or database
migrations are needed.

Do not use a paid merchant's store UUID or enable this for unrelated
merchants; Make's existing test connection is not theirs.

## Test

1. In Make, open scenario `8048150`. Check that its modules read:
   **Custom webhook → Router → A/B filtered branches**, each with
   **Facebook Insights → Array aggregator → Webhook response**.
2. Verify A uses the original Meta connection (ad account 2643291656090778),
   while B uses the *different Facebook login* (ad account 2288403371955039).
   Both branches request **yesterday**, at **ad level**, capped at 100 rows.
   The scenario contains 8 modules: one trigger, one router and three modules
   in each branch.
3. Activate the Make scenario. If its webhook is still listening to learn a
   sample request, finish that learning step before the actual test. A
   learning-mode request is captured and not executed.
4. Deploy backend with both variables, then deploy the frontend PR.
5. Open Metrico from Shopify Admin with an owner/admin user in the **allowlisted
   test store**, visit **Connections**, select **Account A** and click
   **Fetch Account A insights**.
6. Switch to **Account B**; repeat. Then select **A** and repeat once more.
   The backend posts `{"account":"A"}` or `{"account":"B"}` to Make and
   rejects wrong route labels or any rows for the wrong ad account.
7. If the Meta ad accounts have no ads yesterday, both may legitimately produce
   empty reports. This only confirms Make's route responded; it does **not**
   prove cross-account data isolation. Inspect Make execution history for the
   real module call, errors and credits consumed. A generic 'Accepted'
   response is not treated as successful reporting data.

Backend route:
`GET /v1/stores/:storeId/automation/make-meta/http-poc` (availability) and
`POST /v1/stores/:storeId/automation/make-meta/http-poc` with `{"account":"A"}` or `{"account":"B"}` (run).

Both require authenticated store membership and OWNER/ADMIN privileges.
Runs are limited to 12 per 10 minutes per store (a separate Redis bucket from the original 3/hour limit), use a 25-second HTTP deadline,
disallow redirects, and bound the returned data size and record count. The
backend returns only a short allowlist of reporting fields; it does not save
results or link the Make account to a new merchant.

## What this deliberately does not prove

- It does **not** authorize a second merchant's Meta account.
- It does **not** eliminate merchant-specific OAuth requirements.
- It does **not** select a Make connection dynamically inside one module:
  two separate, fixed Make branches are selected by HTTP account label.
- It does **not** send CAPI, update Shopify attribution, or populate production
  Meta reporting tables.

The Make webhook URL is effectively a secret bearer endpoint. Protect and
rotate it if exposed, and disable the scenario after the experiment. Consider
adding Make's webhook API-key protection before any broader use.


## Separate-merchant authorization experiment (same PR)

This is a **different** test from the Insights webhook; it uses Make's official
**Credential Requests v2** API rather than claiming an HTTP webhook can create
a Facebook OAuth connection.

Additional **backend-only** environment variables:

- `MAKE_MERCHANT_POC_TEAM_ID`: Make team ID containing the test scenarios.
- `MAKE_MERCHANT_POC_API_TOKEN`: an **operator-owned** Make API token with
  `credential-requests:read` and `credential-requests:write` scopes; never ask
  merchants to paste a Make token or team ID.

Both experiments are restricted to `MAKE_HTTP_POC_STORE_ID`. This token remains
server-side. Make's Credential Requests feature only works if Make has enabled it
for an authorized Partner/Enterprise operator; ordinary Free access will
generally return a permission error. **No Make scenario module is added by this
experiment**, so it does not consume Make scenario-run credits until a merchant
connection is separately used by a scenario.

From **Connections**, the owner/admin opens **Different merchant · Meta
authorization experiment**, enters the name and email of a **separate,
consenting test recipient** and clicks **Invite second merchant through Make**.
This explicitly asks Make to send an invitation. Make may require the recipient
to sign up or sign in before they can authorize Facebook Ads.

If Make accepts the request, Metrico shows the returned Make-hosted
authorization link and a **Check authorization status** action. The backend
reads the status through Make's API with a signed, store-bound, 24-hour receipt;
there is no public arbitrary Make request-ID lookup, redirect to an untrusted
domain or access to another store's requests.

Endpoints:

- `POST /v1/stores/:storeId/automation/make-meta/http-poc/merchant-request`
  with `{"name":"Your consented test account","email":"test@example.com"}`
- `POST /v1/stores/:storeId/automation/make-meta/http-poc/merchant-status`
  with `{"receipt":"<signed receipt returned by the first call>"}`

Rate limits: two invitation attempts per store per day and twelve status checks
per hour. Both endpoints require authenticated owner/admin membership.

**An `authorized` Make Credential Request means the recipient authorized a
Make credential—not that the Metrico merchant connected Meta.** This
experiment deliberately does **not** switch the existing test scenario to that
new credential or mark the Shopify store connected. To become a real product
flow, Metrico would still need an approved integration/plan, ownership and
account selection validation, safe per-merchant connection binding, data
isolation and a documented permission to embed/resell the connection.

Sources:
- https://developers.make.com/api-documentation/api-reference/credential-requests
- https://help.make.com/credential-requests
