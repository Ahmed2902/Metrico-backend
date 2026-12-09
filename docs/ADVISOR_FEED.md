# Advisor feed API (AHM-176, 03.3)

The API behind the Advisor and Home "Needs attention". It reads the stored Findings (AHM-175), ranks them for this merchant using the Business Brain (AHM-174), and keeps each finding's status.

Status: **Implemented + tested** (unit, DB and route tests). No provider call is involved.

All endpoints are under `/v1/stores/:storeId/findings`. Any member can read and change a finding's status. Only owners and admins close the courier prompt. An active subscription is required.

| Method and path | Purpose |
| --- | --- |
| `GET /?area=&status=&page=&pageSize=` | The ranked feed |
| `GET /:findingId` | One finding with all its evidence, status history and context |
| `POST /:findingId/status` | Change status. Body `{ status, reason?, note?, snoozedUntil? }` |
| `POST /courier-prompt/dismiss` | Close "Connect a courier" for good (owner or admin) |

## Feed

- `area`: `ADS`, `PRODUCTS`, `MONEY`, `DELIVERY`, `CUSTOMERS`, `DATA_QUALITY`.
- `status`: `OPEN` (default, New and Seen), `ALL`, or one of `NEW`, `SEEN`, `DONE`, `DISMISSED`, `SNOOZED`, `RESOLVED`.
- `page` from 1, `pageSize` 1 to 50 (default 20).
- Response: `{ page, pageSize, total, items, counts, courierMode, context }`.
  - `counts` is the number of findings per status inside the chosen area, for tabs.
  - `context` is `{ goals, rules, seasons }` from the Brain: the goals (or null when none is set), all rules, and seasons that are running now or start within 14 days.
- Each item has `kind: 'FINDING'`, the Finding fields without the evidence list (`evidenceCount` instead), `status`, `resolvedAt`, `seasonIds` (seasons overlapping the finding's observation window) and `rank`.
- The evidence list comes from `GET /:findingId`.

## Ranking

Impact first, then confidence, then severity, then id (so the order is stable).

- `rank.impactScore` is the rule's own 0 to 1 score.
- Goals raise it. A boost is added only when the goal is set **and** the evidence is known:
  - ROAS below `targetRoas` (+0.25).
  - Cost per order above `targetCostPerOrder` (+0.20), compared only in the store currency.
  - A margin-trap finding (contribution after ads at or below zero) when `targetMarginPercent` is set (+0.30).
  - Total boost at most 0.4, score at most 1.
- Every boost comes with a plain-language reason in `rank.reasons`, so the screen can say why something ranks high.
- With no goals, or when none applies, the order is impact then confidence. `monthlyRevenueTarget` is not used for ranking yet because no rule is tied to it.

## Status

`NEW`, `SEEN`, `DONE`, `DISMISSED` (needs a `reason`: `NOT_RELEVANT`, `ALREADY_HANDLED`, `DISAGREE`, `OTHER`; optional `note`), `SNOOZED` (needs `snoozedUntil`, in the future, at most 365 days).

- A snooze that has run out shows the finding as `NEW` again.
- A finding that clears by itself is `RESOLVED`. That is derived, never set by a person, and a resolved finding cannot be changed (`409 FINDING_RESOLVED`).
- A `DONE` finding whose condition comes back returns to `NEW`, and the history says the system did it. A dismissed or snoozed one stays as the person left it.
- Every change writes an audit row: who (null for the system), when, from, to, reason, note, snooze date. `GET /:findingId` returns it as `history`, newest first.
- Another store's finding id is `404`, never a leak.

## With and without a courier

- Without a courier, the feed ends with one item `{ kind: 'COURIER_PROMPT', title: 'Connect a courier to see delivery findings', dismissible: true }`. It shows only for `OPEN`, `NEW` or `ALL` status, and for no area or `DELIVERY`. `POST /courier-prompt/dismiss` closes it for good for the store.
- Courier-only rules (`requiresCourier` on the registry entry) never run without a courier, and findings they made earlier are hidden at once if the courier is disconnected. No courier-only rule exists yet. The delivery projects add them.

## Decision on the existing lifecycle

`RecommendationLifecycle` is keyed by occurrence (rule, entity and the observation window), so its state resets whenever the window moves. A status for the feed has to survive that, so it lives on the stable Finding. The existing lifecycle table and its endpoints are left as they are for the current recommendations screen.

## Owner step

Apply migration `20261218000000_finding_status` (columns on `Finding`, one table, two enums). This branch also contains the Business Brain (#278) and Findings (#279) work, which the feed needs.

## Empty feed, courier note and first run

- The "connect a courier" prompt is a note, not a finding. It stays in `items` (last) but is **not** counted in `total`, so a store with no courier and nothing to flag has `total: 0`. The Advisor is fully usable without a courier.
- `generation` says whether findings have been generated yet: `{ status, lastSucceededAt }`. When `lastSucceededAt` is null the first run has not finished; reading the feed asks for one, so the first visit starts it instead of waiting for the daily run. Show "Checking your store" rather than "all clear" in that case.

## Top recommendations (AHM-252)

`GET /v1/stores/:storeId/findings/top?limit=5` (limit 1 to 10, default 5) returns the decisions that matter most, for the Home card. MCP tool: `metrico_get_top_recommendations` (same list; `limit` the same).

- **Which findings:** open (New or Seen; not dismissed, done, snoozed or resolved) and carrying a `decision`. The generator already keeps one decision per entity (precedence in `docs/FINDINGS.md`).
- **Order:** priced decisions in the store currency by `decision.moneyAtStake.low` (the conservative end), highest first; then priced decisions in any other currency, one currency at a time (amounts in different currencies are never compared or added); then decisions that cannot be priced yet, by severity then confidence. Ties break on confidence, severity, then id.
- **Each item:** `rank`, `pricing` (`PRICED` or `UNPRICED`), `rankReason` (for example "Ranked first: at least 900 EGP a week at stake, medium confidence."; an unpriced item says "can't price this yet") and `finding` (the same summary the feed returns, including `decision`).
- **Viewers:** the same rule as the feed: findings about money are not returned at all. The rest keep their action and target; every amount in `decision`, `impact` and `rankReason` is removed. The MCP tool is money-only, so a Viewer's AI client is refused.
