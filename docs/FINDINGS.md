# Findings: one evidence layer for every Advisor signal (AHM-175, 03.2)

A **Finding** is one piece of advice about one subject (a campaign, a product, the store). The Advisor, Home and MCP read Findings and nothing else. Findings are advice only: the contract has no field for an action on an external platform.

Status: **Implemented + tested** (unit and DB tests). No provider call is involved.

## Contract

`src/modules/intelligence/findings/finding.types.ts`

| Field | Meaning |
| --- | --- |
| `id` | `fnd_` plus a hash of store, rule and subject. Not of the date or window, so the same condition tomorrow is the same Finding |
| `area` | `ADS`, `PRODUCTS`, `MONEY`, `DELIVERY`, `CUSTOMERS`, `DATA_QUALITY` |
| `ruleId`, `ruleVersion`, `category`, `severity` | From the rule |
| `subject` | `{ type, id, name }`. `id` is null for the whole store |
| `title`, `why` | The rule's title and summary |
| `impact` | `{ amount, currency, state, score }`. `amount` is the decision's expected money at stake when the rule worked it out, otherwise **Unknown (null)**, never estimated or set to 0. `score` is the rule's 0 to 1 ordering score |
| `decision` | Optional, null for rules that give none (see Decisions below) |
| `confidence` | `{ level HIGH/MEDIUM/LOW, score, limitations[] }` |
| `evidence[]` | `{ key, label, value, unit, state, source }`. `state` is `KNOWN`, `PARTIAL` or `UNKNOWN`. A missing number has `value: null` and `UNKNOWN`. Values that depend on partly mapped ad spend or partly known product cost are `PARTIAL` |
| `nextCheck` | What to look at next, in plain words |
| `freshness` | Observation and comparison window plus when it was evaluated |
| `courierMode` | `none` or `bosta`, the courier connection the store had when it was generated |
| `firstSeenAt`, `lastSeenAt` | Real history, kept across days |

## Decisions (AHM-250, project 12)

A finding can carry a `decision`: what to do, to which named entity, by how much, and what it is worth. It is advice only, there is no field for an action on an ad platform. Rows stored before decisions existed read as `decision: null`. The decision lives in the stored JSON body, so it needed no migration.

`src/modules/intelligence/findings/decision.types.ts`

| Field | Meaning |
| --- | --- |
| `action` | `CUT`, `SCALE`, `HOLD`, `RESTOCK`, `FIX_CREATIVE`, `FIX_LANDING`, `FIX_CHECKOUT`, `FILL_COSTS`, `FIX_TRACKING` |
| `target` | `{ type, id, name }`. Defaults to the finding's subject. `id` is null for the whole store |
| `change` | `{ metric, from, to, percent, unit, currency }` or null, for example daily budget 50 to 35 (`percent` -0.3). `percent` is null when either side is unknown or `from` is 0 |
| `moneyAtStake` | `{ low, expected, high, currency, state, horizonDays, basis }`. `low` is the conservative end and is what ranking uses. `UNKNOWN` carries no numbers and `basis` says what is missing. `PARTIAL` means an input was missing and the amount covers only what was measured |
| `because[]` | One `{ domain, summary, evidenceKeys[] }` per contributing domain: `ADS`, `STOCK`, `MARGIN`, `FUNNEL`, `CREATIVE`, `CUSTOMERS`, `TRACKING` |
| `blockedBy[]` | `{ code, message }`, for example product cost missing |
| `reviewAfterDays` | When to check whether it worked |
| `alsoConsidered[]` | Lower-precedence decisions on the same target, kept as a note |

**One decision per entity.** When several rules decide on the same target, the highest precedence keeps the decision: `FIX_TRACKING`, `FILL_COSTS`, `RESTOCK`, `HOLD`, `FIX_CHECKOUT`, `FIX_LANDING`, `FIX_CREATIVE`, `CUT`, `SCALE`. Equal precedence goes to the larger conservative amount, then arrival order. The losing findings stay as ordinary findings (same id, same history) with their decision removed, and appear in the winner's `alsoConsidered`.

A rule gives a decision by returning `decision` on its `RecommendationDraft`, built with `moneyRange`, `unknownMoney` and `changeOf` from `findings/decision.ts`. The registry fills the target and the currency.

## Registry

Each domain registers the rules it owns in `findings/domains/*.findings.ts`: ads, products, money, customers, data quality. `default-registry.ts` composes them. A new domain (delivery, inventory) adds one file and one line.

The rule functions are unchanged. They still return a `RecommendationDraft`. The registry turns that draft into a Finding, so results are the same as before (a test calls the rule, converts it, and checks the draft was not touched). A test also scans `src/modules` for every `ruleId: '...'` and fails if one is not registered, so a new rule cannot ship without a Finding registration. Generated unified rule ids (`unified_campaign_*`, `unified_group_*`, `unified_ad_*`) are matched by prefix.

If a rule produces a result with no registration, generation keeps the rest, logs a warning and records the rule id in `FindingGeneration.lastUnregisteredRules`.

## Generation and storage

- `FindingsService.build` takes the existing intelligence snapshot, applies the same evidence gate the Advisor already uses (`recommendationHasRequiredEvidence`), and converts what passes.
- `FindingsService.generate` stores the result. A Finding seen again is updated in place and keeps its first-seen time. A Finding that was active and is no longer produced is marked `CLEARED`, not deleted. If it returns it is `ACTIVE` again with the original first-seen time.
- Tables: `Finding` (one row per store and id, full body in `payload`) and `FindingGeneration` (schedule per store). Both have RLS on and client grants revoked, and the Shopify `shop/redact` purge deletes them (tested).

### Schedule

- **Daily:** each store's next 03:00 in its own time zone (`nextDailySyncInstant`, the same helper the other daily jobs use). The worker task is `findings`, and it processes two stores per pass.
- **After a sync:** a database trigger on `SyncRun` (status becomes `SUCCEEDED` or `PARTIAL`) sets `requestedAt` two minutes ahead and wakes the worker. A burst of syncs causes one run. Failed syncs do not request one. No sync code knows about findings.
- **Failure:** the previous Findings stay, and the store retries with a growing delay (5 minutes up to 6 hours).

## Scope notes

- The daily generator covers the rules in the intelligence snapshot (Meta and commerce, store-wide). The unified advertising read takes a provider, account and currency in its request, so it is not part of the daily run. Its rule ids are registered, so `findingRegistry.toFinding(draft, ctx)` converts them for the feed API (AHM-176) when it needs them.
- Subject names come from the same lookup the recommendation lifecycle uses.
- No new rules. Each domain project adds its own through the registry.
- The feed API is AHM-176. MCP resources are AHM-177.

## Owner step

Apply migration `20261217000000_findings` (two tables, two enums, one trigger).
