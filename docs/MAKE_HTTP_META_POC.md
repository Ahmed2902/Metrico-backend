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

The feature stays invisible if either variable is absent or the store ID does
not match. The backend validates that the URL is an opaque HTTPS
`hook.eu1.make.com` webhook. No frontend environment changes or database
migrations are needed.

Do not use a paid merchant's store UUID or enable this for unrelated
merchants; Make's existing test connection is not theirs.

## Test

1. In Make, open scenario `8048150`. Check that its modules read:
   **Custom webhook → Facebook Insights → Array aggregator → Webhook response**.
2. Check the Facebook Insights module is using the intended test Meta account.
   It currently requests **yesterday**, at **ad level**, capped at 100 rows.
3. Activate the Make scenario. If its webhook is still listening to learn a
   sample request, finish that learning step before the actual test. A
   learning-mode request is captured and not executed.
4. Deploy backend with both variables, then deploy the frontend PR.
5. Open Metrico from Shopify Admin with an owner/admin user in the **allowlisted
   test store**, visit **Connections**, and click **Run HTTP Insights test**.
6. A successful request returns report rows (or an empty array for an account
   without ads yesterday). Inspect Make's execution history for module errors
   and actual credits. A generic 'Accepted' response is **not** treated as
   successful data retrieval.

Backend route:
`GET /v1/stores/:storeId/automation/make-meta/http-poc` (availability) and
`POST /v1/stores/:storeId/automation/make-meta/http-poc` with `{}` (run).

Both require authenticated store membership and OWNER/ADMIN privileges.
Runs are limited to 3 per hour per store, use a 25-second HTTP deadline,
disallow redirects, and bound the returned data size and record count. The
backend returns only a short allowlist of reporting fields; it does not save
results or link the Make account to a new merchant.

## What this deliberately does not prove

- It does **not** authorize a second merchant's Meta account.
- It does **not** eliminate merchant-specific OAuth requirements.
- It does **not** select or switch Make connections dynamically.
- It does **not** send CAPI, update Shopify attribution, or populate production
  Meta reporting tables.

The Make webhook URL is effectively a secret bearer endpoint. Protect and
rotate it if exposed, and disable the scenario after the experiment. Consider
adding Make's webhook API-key protection before any broader use.
