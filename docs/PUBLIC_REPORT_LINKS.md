# Public report links (AHM-218)

Share one report snapshot with someone outside the store (an agency, an investor) without exposing anything private.

## Routes

Management, under `/v1/stores/:storeId/report-links` (members may list; owners and admins create, revoke and read logs):

| Method | Path | |
| --- | --- | --- |
| GET | `/?reportId=` | Links, with `status` ACTIVE / EXPIRED / REVOKED, `viewCount`, `lastViewedAt`. Never the token. |
| POST | `/` | `{ reportId, expiresInDays?, neverExpires? }` returns 201 with the link **and its `token` and `url`, shown once**. |
| POST | `/:linkId/revoke` | Revoke now. Safe to repeat. |
| GET | `/:linkId/access?limit=` | Access log: `{ occurredAt, event, country }`, newest first, kept 90 days. |

Public, no sign-in: `GET /v1/public/reports/:token`. The share page is `${FRONTEND_URL}/shared/reports/<token>` and calls it.

## Rules

- **Unguessable.** 32 random bytes (43 URL-safe characters). Only the SHA-256 is stored, so the database cannot reproduce a link.
- **Expiry.** 30 days by default, or `expiresInDays` (1 to 365). `neverExpires: true` is available as an explicit choice. A link can be revoked at any time.
- **One answer for every failure.** Malformed, unknown, revoked, expired, report unreadable, or the store uninstalled Metrico's Shopify app all return the
  same 404 `REPORT_LINK_NOT_FOUND`, so nothing can be learned by probing.
- **Aggregate only.** The public view is the snapshot's cover facts (title, period, completeness, courier mode, version, whether it is the latest),
  source states, what was withheld and why, and the section numbers. `public-view.ts` removes, at any depth, anything that names an order, shipment,
  tracking number, customer, contact detail, address, user or internal path, and removes breakdown rows built from only a few orders (`lowSample`),
  saying how many were left out (`<name>SuppressedRows`). Snapshots are aggregate by construction; this is the second lock. A test puts order ids and a
  customer email into a snapshot and checks they never come out.
- **Not the store's own notes.** A review's `actions` (what to do next) and `decisions` are left out (`INTERNAL_PARTS` in `reports/section-view.ts`). The view
  is cut when it is read, so links made before this rule follow it too. Emails and PDFs to outside addresses follow the same rule.
- **Access log.** Only `{ time, VIEWED | EXPIRED | REVOKED, country }`. The country is the two-letter code the CDN reports (`cf-ipcountry` or
  `x-vercel-ip-country`); the IP address and user agent are never read or stored. Rows older than 90 days are deleted whenever a new row is written for that link.
  Creating and revoking are recorded on the link itself (who and when).
- **Rate limits.** 60 requests per 5 minutes per caller, 300 per hour per link (the limiter keys are hashed).
- **Headers.** `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`.
- At most 20 active links per report.

## Privacy erasure (AHM-66 rules applied)

| Event | What happens |
| --- | --- |
| `shop/redact` | Links, their access logs and the snapshots are deleted in the same transaction (tested). |
| App uninstall / Shopify disconnected | Every public link stops serving at once (404). Data follows the normal retention then `shop/redact`. |
| `customers/redact` | Orders are redacted as before. Snapshots, PDFs, exports and public views hold aggregate figures only, never an order or customer row, so there is nothing subject-linked in them to revoke. Aggregates are anonymous and may stay. |
| Re-import / replay / regeneration | Nothing order-level is stored in a snapshot or a link, so a replay cannot bring erased data back through them. |

## Owner decision to confirm

AHM-65 (research) asked to keep "no expiry" as the default; AHM-218 (the build brief written later) says "expiry date (default 30 days)". This
implements the later brief: 30 days by default, with an explicit never-expires option. Say if the default should be no expiry.

Migration `20261227000000_report_public_links` is written, not applied.
